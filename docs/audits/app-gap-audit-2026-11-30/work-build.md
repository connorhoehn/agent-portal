# Work: Build and Operate

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

Automate, Runbooks, the Agent library, Computers, Runs, Observability, Architecture, Knowledge, Capabilities and Scores in the Work tenant.

This area was walked in 2 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Work, Build and Operate

### Summary
The area loads cleanly: 50 routes walked as the org leader at 1440px gave one failed request, no dialogs, no sideways scroll, and no ISO dates, "undefined", "NaN" or lorem. The eleven in-scope page folders contain no inline styles, and across four other roles no rail entry led to a locked page. The gaps cluster around the life of a dispatched run: its change link is dead, the dispatcher cannot read the review, the run page's reads answer 404, a run in flight is invisible, and Retry never appears on the mock. Money is the second cluster: a run's cost is hidden behind a "Demo data" mark, the dispatcher is never named, and three spend totals cannot be reconciled. The Agent library is a read-only catalogue whose "New asset" button creates something it never lists. Several Observability pages contradict each other or are empty on the mock.

### Top gaps
1. WB-1 The run page's link to its change opens "Page not found".
2. WB-2 Dispatchers cannot read the change their run produced; gates disagree.
3. WB-3 The run page's façade reads answer 404: no timeline, no Retry.
4. WB-4 A run in flight is not on Runs; no cancel.
5. WB-5 The Agent library has no write path.
6. WB-6 Cost shows only "Demo data"; no dispatcher named; totals do not reconcile.
7. WB-7 Three pages disagree on what is deployed.
8. WB-8 A run stays "Needs review" after its change is approved.
9. WB-9 The Inbox counts items the reader cannot decide.
10. WB-10 A prompt cannot be deleted or renamed.

### Findings

#### WB-1: The run page's link to its change opens "Page not found"
- Severity: blocker
- Kind: broken
- Where: /iq/runs/:id, every role that can open Runs, 1440
- Evidence: OBSERVED twice. The page of the run I dispatched shows "Change 6fd6ae06-…" linking to /iq/changes/6fd6ae06-…. A fresh org-leader session opening it got "Page not found. Nothing lives at /iq/changes/6fd6ae06-…" (fin-01-iq-changes.png).
- Why: `portal/src/pages/iq/RunPage.tsx:135` builds `/iq/changes/<id>`; the only change route is `/admin/changes/:id` (`portal/src/App.tsx:883`).
- Fix: point the link at `/admin/changes/:id` or add a redirect, and label it with the change's title instead of a UUID. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `e23bf6199`. The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.

#### WB-2: The people who dispatch a run cannot read the change it produced
- Severity: major
- Kind: trust
- Where: /admin/changes and /admin/changes/:id; sme, program-owner, org-leader
- Evidence: OBSERVED in two walks and the role sweep. `GET /api/sdlc/changes` answers 200 for sme and hr-admin, 403 for program-owner and org-leader. Program owner: list and detail say "You cannot see the review queue … Switch to HR Admin from the identity menu", and Mia Singh holds no hr-admin grant. Org leader: the detail page says "Ask an org-leader for program-owner or hr-admin" to the org leader. SME: the list loads with Approve and Reject, but "Review diff" opens a lock page (run-06 and run-07 screenshots).
- Why: reads need `ManageDevbox` (`middleware/src/routes/sdlc.ts:38`); the portal gates the list to four roles (`portal/src/App.tsx:877`) and the detail to hr-admin and program-owner (`:884`).
- Fix: decide who reviews agent changes (at least let a dispatcher read their own run's change), make the route gates match the API, and have lock text offer only roles the reader holds. Size M. Repo: portal and middleware
- Ledger: new
- Fixed: 1 December, `e23bf6199`. The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.

#### WB-3: The run page asks the runs API for the wrong id, so the timeline never loads and Retry is never offered
- Severity: major
- Kind: broken
- Where: /iq/runs/:id; org-leader, program-owner
- Evidence: OBSERVED in three sessions. For the governed run, `GET /api/runs/job%3Ad06f760c-…` and `…/steps` answered 404 with a console error each time. For seeded failed run `sess-auth-07`, those two and `GET /api/runs/sess-auth-07/brief` answered 404, and the page had no Retry button (fin-04-failed-run.png).
- Why: `facadeIdOf` prefixes any bare reference with `job:` (`portal/src/pages/iq/runsModel.ts:51`), but a governed run's id in `GET /api/runs` is `project-run:<ref>`. Retry needs that read to say the run is a queue job (`runsModel.ts:162`, `portal/src/pages/iq/RunPage.tsx:83`), and the seeded failed runs are not jobs there.
- Fix: resolve the id from the report's executor, or let the API look a reference up across its sources; seed failed runs that are real queue jobs. Size M. Repo: portal and middleware (mock)
- Ledger: new
- Fixed: 1 December, `e23bf6199`. The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.

#### WB-4: A run in flight is not on the Runs page, the Inbox says it is, and there is no cancel
- Severity: major
- Kind: missing
- Where: /iq/work, /iq/work/queue, /iq/runs; org-leader
- Evidence: OBSERVED. I dispatched a new work item with the dispatch deck's own request; it went from running to finished in 5.4 seconds with no queued or waiting state. The Inbox says "2 dispatched runs … are running outside the queue; Runs lists them", but its "View runs" and "All runs" links open the Queue, and /iq/runs showed 7 finished rows and none running while `GET /api/runs` held running records. The two "Running now outside the queue" rows aged from 27 minutes to an hour unchanged, with only a "work item" link. No cancel or stop control exists on Queue or Runs.
- Why: /iq/runs reads only run reports (`portal/src/pages/iq/RunsPage.tsx:2`); the copy and links are at `portal/src/pages/work/WorkHomePage.tsx:146-157`.
- Fix: show in-flight runs on Runs with their state and a cancel, correct the Inbox copy and link, and give the mock a paced run that waits on a question. Size M. Repo: portal and middleware (mock)
- Ledger: new
- Fixed: 1 December, `4c8eb6eee`. An assignee edits their own item and a contributor posts in their initiative's discussion; runs in flight show on Runs and can be cancelled with the hold released; the Inbox counts only what the reader can decide and lists recent answers; the org leader requeues failed jobs from the page.

#### WB-5: The Agent library has no write path, and "New asset" makes something it never lists
- Severity: major
- Kind: missing
- Where: /iq/library, /iq/prompts, /iq/search; org-leader
- Evidence: OBSERVED. "New asset" opens /iq/prompts?mode=create; I created `orgiq-audit-lane-prompt` (`POST /api/observability/canary/library` 200, persisted, edit and "Save draft" worked). The Agent library still listed its 6 assets, and /iq/search for the name returned 0 results (lib-03-library-after.png, lib-04-search.png). READ: the library API has only two reads.
- Why: `middleware/src/routes/library.ts:19,37` are the only routes; the button navigates to Prompt Studio, a different store (`portal/src/pages/library/LibraryPage.tsx:163`).
- Fix: either list Prompt Studio prompts in the library or give library assets create, edit, version and retire; index prompts in Search. Size L. Repo: portal and middleware
- Ledger: new

#### WB-6: A run's cost shows only "Demo data", the dispatcher is never named, and three spend totals do not reconcile
- Severity: major
- Kind: money
- Where: /iq/runs, /iq/runs/:id, /admin/bots, /admin/observability/cost
- Evidence: OBSERVED. Every Runs row and the run page show "Demo data" in place of a cost, while my run's report carries `billedUsd 0.09, basis simulated` and `GET /api/me/spend` reports $9.38 known this month for the same person. I did not confirm the $0.09 is inside that figure. "Who ran it" reads "Bot" for the run Vera Green dispatched. Bots says "$1.53 spent today"; Observability Cost says "$0.402 total across 335 invocations"; nothing relates them.
- Why: the mark is the portal workaround at `portal/src/pages/iq/RunPage.tsx:159,262`; the totals' sources were not traced.
- Fix: show the figure beside the mark, name the dispatcher on the row, and state on each total what it covers. Size M. Repo: portal
- Ledger: new (the mark itself is row U-1; the spend map is row P-5)
- Fixed: 1 December, `210d686d7`. A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.

#### WB-7: Three pages disagree on what is deployed
- Severity: major
- Kind: content
- Where: /iq/prompt-ops, /admin/observability/summary, /iq/agents; org-leader
- Evidence: OBSERVED (prompt-ops twice). "What is deployed" says "0 runtimes, 0 healthy, no runtimes deployed". Observability Overview says "Deployed agents 9, 8 healthy, 1 not healthy, live from AgentCore Runtime, not a static list". Architecture says "8/9 Online" (sheet-build-2.png, sheet-oper-1.png, sheet-oper-3.png).
- Why: not traced; the pages read different sources.
- Fix: feed "What is deployed" from the same runtime list as Observability on the mock. Size S. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-8: A run stays "Needs review" after its change is recorded as approved
- Severity: minor
- Kind: content
- Where: /iq/runs, /iq/runs/:id, /iq/work, /admin/changes
- Evidence: OBSERVED. My run's outcome is "Needs review" on the list and page minutes later; its change has status approved (policy version 1, no decider, created in the same second) and sits under "Recent, approved" with "Deliver as pull request" for hr-admin. The Inbox shows "0 Waiting for review".
- Why: the outcome is written once into the run report; the change's state is not read back.
- Fix: derive the shown outcome from the change's current state, or word it "Awaiting delivery". Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `e23bf6199`. The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.

#### WB-9: The Inbox counts items the reader cannot decide
- Severity: minor
- Kind: missing
- Where: /iq/work; org-leader
- Evidence: OBSERVED before and after a reload. After I answered the one agent question, "Needs your attention" stayed at 2. Both items are graph-change proposals whose pane says "Your access allows you to read this review, but not decide it" (fin-02-answered.png, fin-03-inbox-reload.png).
- Why: not traced.
- Fix: count only what the reader can act on, or split "for you" from "for information". Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `4c8eb6eee`. An assignee edits their own item and a contributor posts in their initiative's discussion; runs in flight show on Runs and can be cancelled with the hold released; the Inbox counts only what the reader can decide and lists recent answers; the org leader requeues failed jobs from the page.

#### WB-10: A prompt cannot be deleted or renamed
- Severity: minor
- Kind: missing
- Where: /iq/prompts; org-leader
- Evidence: READ and OBSERVED. A selected prompt offers Test and Edit; edit mode offers Cancel, Save draft and Publish new version. My test prompt cannot be removed.
- Why: `middleware/src/routes/canary-library.ts` has create (`:278`), draft (`:387`), publish (`:516`), invoke (`:593`) and optimize (`:729`), and no delete.
- Fix: add archive or delete with a confirmation. Size M. Repo: portal and middleware
- Ledger: new

#### WB-11: An answered agent question leaves no trace
- Severity: minor
- Kind: missing
- Where: /iq/work; org-leader
- Evidence: OBSERVED. Answering worked (`POST /api/lab/consults/con-mock-1/answer` 200, toast "Answer sent", an "Answered" strip with Dismiss). After a reload the page shows nothing of the question or my answer, and there is no way to correct it.
- Why: the Inbox lists only pending items; no history view was found.
- Fix: keep answered questions in a short "Recently answered" list linked to the run they unblocked. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `4c8eb6eee`. An assignee edits their own item and a contributor posts in their initiative's discussion; runs in flight show on Runs and can be cancelled with the hold released; the Inbox counts only what the reader can decide and lists recent answers; the org leader requeues failed jobs from the page.

#### WB-12: "Runs" names four different things
- Severity: minor
- Kind: consistency
- Where: /iq/runs, /admin/observability/invocations, /iq/work/queue, /iq/work
- Evidence: OBSERVED. Operate's Runs lists 7 run reports. Observability's page titled "Runs" lists the last 50 model invocations of 335. The Queue counts 78 jobs. The Inbox's "Recent runs" lists queue jobs. `GET /api/runs` reports a total of 185.
- Why: each page reads a different source under one word.
- Fix: rename Observability's page "Invocations" and the Inbox table "Recent jobs". Size S. Repo: portal
- Ledger: new
- Overlap with Pipelines: Work's Automate and the Pipelines tenant both speak of runs, bots and agents; Pipelines lists agents and bots as sources (`portal/src/App.tsx:501-502`) and redirects its runbooks route to workflows (`:477`), so the same nouns mean different things in two products.
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-13: Two pages are called "Changes", and the code review queue has no rail entry
- Severity: minor
- Kind: consistency
- Where: /iq/work/changes, /admin/changes
- Evidence: OBSERVED and READ. The Automate rail's "Changes" opens a page titled "Graph updates" under the breadcrumb "Changes". The code review queue, titled "Changes" with the same breadcrumb, is reachable only from the command palette and cross links.
- Why: the rail lists only /iq/work/changes (`portal/src/pages/work/automateNav.tsx:22-28`); the palette entry is `portal/src/components/shell/portalCommands.ts:149`.
- Fix: name the rail entry "Graph updates" and add "Code review". Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-14: Sessions says memory is not configured while Memory shows 100 events
- Severity: minor
- Kind: content
- Where: /admin/observability/sessions, /admin/observability/memory; org-leader
- Evidence: OBSERVED once. Sessions: "AgentCore Memory is not configured … nothing can be read here". Memory: "100 events in last 24h, 45 cold sessions" with per-agent tables (sheet-oper-1.png, sheet-oper-2.png).
- Why: not traced.
- Fix: give the mock a memory id so Sessions reads the same fixture. Size S. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-15: Capabilities pages are dead ends on the mock
- Severity: minor
- Kind: dead-end
- Where: /admin/capabilities, /admin/capabilities/browser, /admin/capabilities/guardrails; org-leader
- Evidence: OBSERVED once. Browser opens on a red banner saying the configured profile does not exist and everything on the page will fail until an environment file is corrected. Guardrails says "Mutation API not yet available". Capabilities ends with a note narrating a refactor ("Prompts moved to Prompts, which is the same page this section used to render a second copy of") (sheet-oper-3.png).
- Why: the mock seeds a stale browser profile; the page copy carries developer notes.
- Fix: seed a working profile, and remove the refactor note and the "not yet available" line or make it an action. Size S. Repo: portal and middleware (mock)
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-16: The mock run's diff has nothing to do with its work item
- Severity: minor
- Kind: mock-only
- Where: /iq/runs/:id, /admin/changes/:id
- Evidence: OBSERVED once. A story about rotating a signing key in the auth service reported changes to `src/collector/sampler.ts` and its test, a trace sampler, with a generic summary.
- Why: not traced; the mock runner appears to return one fixed diff.
- Fix: pick the canned diff by repository. Size S. Repo: middleware (mock)
- Ledger: new

#### WB-17: Raw ids and model ids on screen
- Severity: minor
- Kind: content
- Where: several pages; org-leader and hr-admin
- Evidence: OBSERVED. The run page labels its change link with a UUID. The Changes list and review show `us.anthropic.claude-haiku-4-5-20251001-v1:0` and `amazon.nova-pro-v1:0`. Tool Calls shows `mock-inv-2` and others. Rollout shows `mock-supervisor-system-prompt`. Drift, Memory and Approvals show `orgiq-search` where Overview says "Search". The Inbox pane shows `box-mock-0002` and `adr-d-vectordb`.
- Why: ids rendered where a name exists.
- Fix: map agent, model and record ids to display names in these views. Size M. Repo: portal
- Ledger: new

#### WB-18: Work's Observability shows the Assessment tenant's agents
- Severity: minor
- Kind: trust
- Where: /admin/observability/summary; org-leader
- Evidence: OBSERVED once. The fleet tiles include "Assessment scorer" and "Assessment drafter", each at 0 runs (sheet-oper-1.png).
- Why: not traced; the fleet list is not filtered by tenant.
- Fix: filter the fleet to the reader's tenant. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `d65991603`. Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.

#### WB-19: Feeds and columns that are empty on the mock
- Severity: minor
- Kind: mock-only
- Where: Capability Events, Code Interpreter, Per-Agent Metrics, Knowledge registry
- Evidence: OBSERVED once. Capability Events is empty. Code Interpreter lists 2 active sessions with 0 traces, 0 executions and 0 past sessions, and its empty text says "Use Run Python" while the page's only two controls are the session rows. Per-Agent Metrics shows "—" for tokens on all six agents. The registry shows "—" for Documents and Last sync on all three rows.
- Why: in-memory feeds start empty; the fixtures lack these fields.
- Fix: seed a few events and the missing fields; point the empty text at an action that exists. Size S. Repo: middleware (mock) and portal
- Ledger: new

#### WB-20: HR admin's Observability Overview requests data it may not read
- Severity: minor
- Kind: broken
- Where: /admin/observability/summary; hr-admin
- Evidence: OBSERVED once. `GET /api/capabilities/guardrail/metrics?hours=6` answered 403 with a console error.
- Why: the Guardrails page is org-leader only (`portal/src/App.tsx:959`), but the Overview asks for its metrics for every role.
- Fix: skip the request, or allow the read, for hr-admin. Size S. Repo: portal
- Ledger: new

#### WB-21: Switching role in a second session signs the first one out
- Severity: minor
- Kind: consistency
- Where: session API; outside this lane's scope
- Evidence: OBSERVED with two sessions of one person. The first session answered 200 after the second sign-in and 401 once the second session switched role. This may be intended.
- Why: not traced.
- Fix: if intended, show a "signed in elsewhere" notice rather than failing requests. Size S. Repo: middleware and portal
- Ledger: new

#### WB-22: Knowledge counts disagree on one page
- Severity: polish
- Kind: content
- Where: /admin/knowledge; org-leader
- Evidence: OBSERVED once. The table says "3 of 3 knowledge bases"; the summary below says "2 knowledge bases" and "2 live knowledge bases" (sheet-oper-3.png).
- Why: registered and live counts share one noun.
- Fix: say "3 registered, 2 live". Size S. Repo: portal
- Ledger: new

#### WB-23: The local runs empty state names no next action
- Severity: polish
- Kind: rule
- Where: /iq/runs?executor=local; org-leader
- Evidence: OBSERVED. "Your machine, 0 runs. No run matches these filters."
- Why: the generic filter empty state is used when nothing is paired.
- Fix: say no machine is paired and link to Computers. Size S. Repo: portal
- Ledger: new

#### WB-24: Scores says "never updated", and Compare has no heading
- Severity: polish
- Kind: content
- Where: /iq/scores, /iq/scores/compare; org-leader
- Evidence: OBSERVED once. The Scores header reads "59 people scored … never updated"; Compare renders no h1. The three pages agree on 59 people (the six cohorts sum to 59).
- Why: not traced.
- Fix: seed a computed-at time; add the page title. Size S. Repo: middleware (mock) and portal
- Ledger: new

#### WB-25: Raw text classes on Inbox links
- Severity: polish
- Kind: rule
- Where: `portal/src/pages/work/WorkHomePage.tsx:148,157`
- Evidence: READ. Both links carry `className="text-sm text-primary hover:underline"` instead of a library text token.
- Why: hand-written classes.
- Fix: use the library's link or text component. Size S. Repo: portal
- Ledger: new

### Already known
- U-1: the "Demo data" mark is a portal workaround; it is the only thing in the cost cell on every run row and run page.
- A-9: the mock world has fewer runs than one page; I saw 6 seeded reports, all in one initiative, all with simulated cost.
- P-5: the spend map is not reconciled with the ledger code; WB-6 is what a user sees of it.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Automate: Inbox, Queue, Findings, Graph updates | org-leader; four others loaded | walked (answer a question); the rest first render | |
| Dispatch a run and follow it | org-leader dispatched; followed as org-leader, program-owner, sme, hr-admin | walked | no queued or waiting state occurred; Retry not offered; no cancel found |
| Code review queue and one change | program-owner, org-leader, sme, hr-admin | walked, read only | approve and deliver not pressed |
| Bots | five roles loaded | first render and API gate | create, edit, delete not exercised |
| Runbooks: Library, Obstacles, Proposals | org-leader; four others loaded | first render | |
| Agent library, Prompt Studio, What is deployed, Versions, Diff, Evals | org-leader | walked (create, edit, save draft) | publish and rollout not exercised |
| Computers, Code Interpreter | org-leader; four others loaded Computers | first render | nothing paired or started, by rule |
| Runs list and run page | org-leader, program-owner, sme, hr-admin | walked | |
| Observability, 19 pages | org-leader; Overview as four others | first render and screenshots | the access log listed this session's own reads; on six chart pages the first table row starts 576 to 1,005px down |
| Architecture | org-leader | first render | hand-placed diagram with live counts; a banner says 3 agents are not on it |
| Knowledge and registry | org-leader | first render | one ingest page loaded as hr-admin |
| Capabilities, Guardrails, Browser | org-leader | first render | |
| Scores, Cohorts, Compare | org-leader | first render | |
| Invoke, Canary | org-leader | first render | Invoke redirects to Search's Answer tab |

### Not covered
- The 390px viewport: not walked.
- Runbooks: reading one, accepting or rejecting a proposal, retire and restore, "Write a runbook for this", and running a runbook.
- Bots: create, edit, pause, run now, delete.
- Knowledge: no ingest was performed, the drop page was not opened, and search after ingest was not tried.
- Cancel of a run or job, requeue from Findings' failed view, and the Queue's row actions.
- Computers: "Pair a machine" and "Start a lab machine" were not pressed and no worker was started, by rule; the code behind them was not read.
- Scores: the compare flow with people selected, and any tie between scores and runs.
- Observability: whether its numbers move with new traffic was not tested.
- The no-modal rule on interactions: only page-load dialog counts (none on 50 pages) were recorded.
- Seen once and not re-checked from a fresh session: WB-14, WB-15, WB-18, WB-19, WB-20, WB-22.
- Unverified: as hr-admin on Rollout, the console reported a failed WebSocket to the middleware's `/ws`; this may be particular to this lane's stack.
- For the footer lane: the bar read "Needs review · Nothing is waiting on a person" after the question was answered.
- Reason for the gaps: the machine appears to have slept mid-lane, which used up the time budget.

## Work, Build and Operate (second pass)

### Summary
The flows the first pass did not reach mostly work at the surface and break one step in. A bot can be created, edited in place, paused and run, but on the mock it cannot be deleted, its guardrails never act, and its list row never changes. The runbook loop reads well, yet the form behind "Write a runbook for this" crashes on its own template, and no live run on the mock reports back. Knowledge accepts an upload through a share link and then cannot index, list or delete it. Scores' compare flow is empty, and the scores themselves reach every role through another API. Observability labels fixed pictures as live. At phone width the Runbooks module and Prompt Studio are unusable.

### Top gaps
1. WB-34 The new-runbook form crashes the page on its own template.
2. WB-26 A bot cannot be deleted on the mock.
3. WB-27 Bot guardrails and list figures never move on the mock.
4. WB-48 Compare is empty for any selection.
5. WB-41 An uploaded document is never indexed.
6. WB-36 The mock cannot show a runbook changing a run.
7. WB-49 Scores leak to every role through the graph API.
8. WB-52 Observability says "Live" over static data.
9. WB-43 Performance reviews are listable by a member.
10. WB-46 The org leader cannot requeue failed jobs from the page.

### Findings

#### WB-26: A bot cannot be deleted on the mock
- Severity: major
- Kind: broken
- Where: /admin/bots/:id, org-leader, 1440
- Evidence: OBSERVED twice. Delete, then "Delete bot" in the confirmation, sent `DELETE /api/bots/<id>` and got 404 `{"error":"No such bot"}`. The toast read "Could not delete. No such bot", the page stayed, and the bot was still listed. Pause and resume on the same bot answered 200.
- Why: `deleteBotRow` returns false whenever the mock is on (`middleware/src/providers/bots.ts:757`), and the route turns that into "No such bot" (`middleware/src/routes/bots.ts:778`).
- Fix: remove the row from the mock roster, as the pause path already does. Size S. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `be974425f`. A bot can be deleted and keeps its runs on record; its run cap and daily budget trip on the mock; its row updates after a run and Run confirms what it may spend; its schedule reads in words and can be edited; the PR trigger's wording says what it does.

#### WB-27: A bot's run cap and daily budget never trip on the mock, and its list row never updates
- Severity: major
- Kind: money
- Where: /admin/bots, /admin/bots/:id, org-leader
- Evidence: OBSERVED. I created a bot with "Max runs per day 3" and ran it four times; all four finished at $0.09. Afterwards `GET /api/bots` still gave it `lastRunAt null, todaySpendUsd 0, todayRunCount 0`. The list said "never fired", and the header stayed at "$1.53 spent today". The bot's own Runs tab showed all four runs and their cost.
- Why: the mock derives those three figures once, when the row is built (`middleware/src/providers/bots.ts:658`, `middleware/src/mock/bots.ts:554`). `markBotRanRow` returns early on the mock (`providers/bots.ts:792`). The fire guard reads the frozen figures (`middleware/src/lib/bot-runner.ts:93-108`), so the cap and the "hard cap" daily budget can never act.
- Fix: derive the figures at read time from the run history the detail page already uses. Size S. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `be974425f`. A bot can be deleted and keeps its runs on record; its run cap and daily budget trip on the mock; its row updates after a run and Run confirms what it may spend; its schedule reads in words and can be edited; the PR trigger's wording says what it does.

#### WB-28: "New bot" is a five-step wizard in a modal, followed by a second modal
- Severity: minor
- Kind: rule
- Where: /admin/bots, org-leader, 1440
- Evidence: OBSERVED. "+ New bot" opens a 560px dialog titled "New bot, Step 1 of 5, Template" that runs through Target, Guardrails, Trigger and Review. Launch replaces it with a dialog "<name> is live" (bots-02-wizard.png, bots-04-review.png).
- Why: `portal/src/pages/bots/BotCreateWizard.tsx:317` wraps the wizard in the library `Modal`.
- Fix: move the wizard into the page layout, as the new-runbook form and the share-link form already are. Size M. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### WB-29: The links from a bot's run lead its owner to lock pages
- Severity: minor
- Kind: dead-end
- Where: /admin/bots/:id Runs tab, org-leader
- Evidence: OBSERVED twice. Each run row has "change" and "run" links. "run" opens `/admin/projects?project=…&run=…`, which shows "Codebases needs hr-admin… Ask an org-leader for hr-admin" to the org leader. "change" opens the review list, which answers 403 for her (first-pass WB-2), not the change itself.
- Why: `portal/src/pages/bots/BotDetailPage.tsx:236` links to a page gated to hr-admin, while the Bots pages open for four roles (`portal/src/App.tsx:864-873`).
- Fix: link the run to `/iq/runs/<ref>` and the change to its own page; make the gates agree. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `e23bf6199`. The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.

#### WB-30: A bot's schedule, name and target cannot be changed, and the schedule is a raw cron string everywhere
- Severity: minor
- Kind: missing
- Where: /admin/bots, /admin/bots/:id
- Evidence: OBSERVED. The detail page edits only Mission and Guardrails, both in place. The list's Schedule column, the detail header and the wizard's review step show strings such as `30 6 * * 2,4`, with no plain reading, timezone or next run time. The wizard's Template step offers work-item types (Epic, Story, Bug), so a "Tech-debt hunter" is labelled "bug".
- Why: the API accepts name, trigger, schedule and target on PATCH (`middleware/src/routes/bots.ts:712-735`), but the page sends only the prompt and guardrails (`BotDetailPage.tsx:380,395`).
- Fix: add a Trigger edit, and show the schedule in words with its next run. Size M. Repo: portal
- Ledger: new
- Fixed: 1 December, `be974425f`. A bot can be deleted and keeps its runs on record; its run cap and daily budget trip on the mock; its row updates after a run and Run confirms what it may spend; its schedule reads in words and can be edited; the PR trigger's wording says what it does.

#### WB-31: The "On new PRs" trigger never fires, and the first preset uses it
- Severity: minor
- Kind: dead-end
- Where: New bot wizard, step 4
- Evidence: OBSERVED and READ. The option reads "On new PRs: stored now, activates with the PR poller". The first preset, "PR code analysis: Review every new PR", selects it.
- Why: no poller exists; such a bot is "stored, polled in a later phase" (`middleware/src/lib/bot-scheduler.ts:68`), and the preset is at `portal/src/pages/bots/botTemplates.ts:32`.
- Fix: hide the option and the preset until the poller exists. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `be974425f`. A bot can be deleted and keeps its runs on record; its run cap and daily budget trip on the mock; its row updates after a run and Run confirms what it may spend; its schedule reads in words and can be edited; the PR trigger's wording says what it does.

#### WB-32: "Run now" on a list row spends with no confirmation, and the row buttons are shown to people who may not use them
- Severity: minor
- Kind: money
- Where: /admin/bots, program-owner and org-leader
- Evidence: OBSERVED. On the detail page "Run now" opens an instruction box and a second "Run". On the list the same control posts at once. The program owner saw 26 Run and Pause buttons; the ones tried answered 403 "you can only manage bots on initiatives you own or contribute to".
- Why: the list posts directly (`portal/src/pages/bots/BotsPage.tsx:156`) and gates its buttons on the role-wide capability only (`:125`, `:294`). The server's per-initiative check is correct.
- Fix: reuse the detail page's confirm step, and hide or disable row actions outside the reader's initiatives. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `be974425f`. A bot can be deleted and keeps its runs on record; its run cap and daily budget trip on the mock; its row updates after a run and Run confirms what it may spend; its schedule reads in words and can be edited; the PR trigger's wording says what it does.

#### WB-33: A bot and its runs cannot be found by name
- Severity: minor
- Kind: missing
- Where: /iq/search, /iq/runs
- Evidence: OBSERVED. `GET /api/search?q=finops-daily-sweep` returned 0 results in Work. On Runs, my bot's four runs are titled "Run" with "Bot" under "Who ran it"; the bot's name is nowhere on the page, while seeded rows carry theirs.
- Why: bot writes are indexed under the Pipelines tenant (`middleware/src/providers/bots.ts:752,766,788`). The cause of the missing run title was not traced.
- Fix: index bots for Work as well, and title a bot's run with the bot's name and the person who pressed Run. Size S. Repo: middleware
- Ledger: new (related to row CI-8)

#### WB-34: "Send for review" on the new-runbook form crashes the page, and the form's own starting text triggers it
- Severity: blocker
- Kind: broken
- Where: /iq/runbooks?new=1 (reached from "Write a runbook for this"), org-leader
- Evidence: OBSERVED twice. I filled Name and "Why keep this", left the Body as the form supplies it, and pressed "Send for review". `POST /api/runbooks/proposals` answered 422 with `problems: [{line: 7, message: …}]`. The whole page was replaced by "This page hit an error: Objects are not valid as a React child (found: object with keys {line, message})", and what I had typed was gone (re2-runbook-crash.png).
- Why: the form types `problems` as strings and renders them (`portal/src/pages/runbooks/NewRunbookForm.tsx:29,33,89`), but the server sends objects. The prefilled body has an empty bullet under "Use when", which the parser rejects.
- Fix: render each problem as "line N: message", and make the starting text pass the parser. Size S. Repo: portal
- Ledger: new
- Fixed: 30 November, `02240e622`. A childless epic shows with Add story; the runbook form renders the server's problems and its starting text passes; the mock picks its answer from the question alone.

#### WB-35: Runbooks are matched to a run by single shared words
- Severity: minor
- Kind: missing
- Where: the brief of any dispatched run
- Evidence: OBSERVED. The brief of my tech-debt bot's run on the zero-trust repository contained "Journey validation" (2,592 tokens, reason "shares stale, run; org-wide") and "Gateway presence API" (743 tokens, reason "shares api; org-wide"). The two filled 86% of the 3,872 tokens used.
- Why: READ by a sub-agent: selection is scope, then a label hit or one shared stemmed term, at most two runbooks (`middleware/src/lib/runbooks/select.ts:126`).
- Fix: require a minimum overlap, or ignore common words such as "run" and "api". Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `ee985fa23`. On the mock an uploaded document syncs, is listed, is found in search by its text and can be deleted; the Documents tab reads the mock and says a refused credential in plain words; the Landing zone tab lists files; a runbook is no longer matched to a run on common words.

#### WB-36: On the mock a runbook cannot be seen to change what a run does
- Severity: major
- Kind: mock-only
- Where: /iq/runs/:id, /iq/runbooks/:id Runs tab
- Evidence: OBSERVED. A person can see which runbooks a run was given: the run page has a Runbooks tab, the runbook has a Runs tab, and `/iq/runs?runbook=<id>` filters. But all four of my runs read "This run did not report", the runbook's tab says "4 runs were given it… 4 did not say", and every run produced the same two-file change at $0.09.
- Why: READ by a sub-agent: the mock's outcome is fixed by work-item labels (`middleware/src/mock/run-report-fixtures.ts:40`), with one hand-wired exception (`:87`).
- Fix: let the mock runner report "followed" for a runbook it was given and vary the outcome for at least one seeded obstacle. Size M. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `79e4ad1c2`. A run reports what it did with each runbook it was given; a runbook can be retired and a proposal withdrawn or corrected, each with a reason and a record; a draft is linted before filing; the Runbooks pages open on the latest item.

#### WB-37: A person cannot retire a runbook, withdraw a proposal, or correct one filed with errors
- Severity: minor
- Kind: missing
- Where: /iq/runbooks/:id, /iq/runbooks/proposals/:pid
- Evidence: OBSERVED and READ. The runbook page offers Read, History, Runs, "Suggest an edit" and "Copy markdown" only. My proposal was "Filed, with lint errors" (shown as rule ids "R-verify" and "R-rollback", and only after filing); its page gave me no withdraw or correct control. Retiring worked through the API with a reason, and "Propose restoring it" then worked from the page.
- Why: nothing in the portal calls `POST /api/runbooks/:id/retire` (`middleware/src/routes/runbooks.ts:1037`) or the withdraw route (`:973`); `portal/src/pages/runbooks/ProposalsTab.tsx:2` wrongly says no withdraw route exists.
- Fix: add Retire (with a reason) and Withdraw, and run the lint before filing. Size M. Repo: portal
- Ledger: new
- Fixed: 1 December, `79e4ad1c2`. A run reports what it did with each runbook it was given; a runbook can be retired and a proposal withdrawn or corrected, each with a reason and a record; a draft is linted before filing; the Runbooks pages open on the latest item.

#### WB-38: Rejecting a proposal with the "optional" reason left blank is refused
- Severity: minor
- Kind: broken
- Where: /iq/runbooks/proposals/:pid, org-leader
- Evidence: OBSERVED. The field reads "Why? (optional, helps the next draft)". "Reject change" with it empty answered 400, and the page showed "Not done. a rejection needs a `note` saying why".
- Why: the server requires the note (`middleware/src/routes/runbooks.ts:957`); READ by a sub-agent: the label comes from the library's `ChangeReviewCard`.
- Fix: mark the field required and disable the button until it is filled. Size S. Repo: ui-components
- Ledger: new

#### WB-39: A runbook written from an obstacle can be decided only by an org leader, and a single failed run offers no way to write one
- Severity: minor
- Kind: missing
- Where: /iq/runbooks/obstacles, /iq/runs/:id
- Evidence: READ by a sub-agent, partly OBSERVED. The button exists only on obstacle rows, and an obstacle lists only after two runs hit it (`middleware/src/lib/run-reports/recurring-obstacles.ts:64`). The form sends no work item, so the proposal has no area and only an org leader or admin may decide it (`middleware/src/routes/runbooks.ts:827`). I saw the same rule refuse the SME on an org-wide runbook, and the server refuse my own proposal with "you cannot decide your own proposal".
- Why: as cited.
- Fix: carry the obstacle's initiative into the proposal, and add the button to a failed run's Report tab. Size M. Repo: portal and middleware
- Ledger: new

#### WB-40: The runbook library mixes the demo organisation's story with this product's own engineering notes
- Severity: minor
- Kind: content
- Where: /iq/runbooks, org-leader
- Evidence: OBSERVED. Four of the seven runbooks are about releasing a packed-tarball library, journey walks, the gateway's presence API and debugging websockets over DevTools. On one Runs tab the sentence says "1 run was given it" above a table headed "Runs that were given it 3". A drift note prints the date as "2026-11-30".
- Why: seed content (`middleware/src/mock/runbooks.seed.ts`).
- Fix: reseed with procedures from the Auth Migration story, and make the two counts use one window. Size M. Repo: middleware (mock)
- Ledger: new

#### WB-41: An uploaded document can never be indexed or found on the mock
- Severity: major
- Kind: broken
- Where: /admin/knowledge, /drop/:token, /iq/search; hr-admin and an anonymous visitor
- Evidence: OBSERVED. I made a share link (an in-page form, shown once), opened it signed out, and uploaded a small markdown file; the drop page said "1 file is in". "Sync now" answered 200 with a job that stayed "STARTING, scanned 0, indexed 0". Six minutes later the Knowledge page still said the sync was starting and "Nothing to do but wait". Documents stayed at 14, and search for a word from the file returned 0.
- Why: the mock's sync job never advances; not traced further.
- Fix: have the mock job complete and add landing-zone files to the document list and the search index. Size M. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `ee985fa23`. On the mock an uploaded document syncs, is listed, is found in search by its text and can be deleted; the Documents tab reads the mock and says a refused credential in plain words; the Landing zone tab lists files; a runbook is no longer matched to a run on common words.

#### WB-42: The knowledge base's Documents tab shows a cloud credentials error on the mock, and its Landing zone tab lists nothing
- Severity: major
- Kind: broken
- Where: /admin/knowledge/registry/:id, hr-admin
- Evidence: OBSERVED twice. Documents: "Could not load the document listing. The security token included in the request is invalid." Landing zone: one sentence telling the reader to "Upload documents to this S3 prefix", with no file list, no upload control and no request for the files, although the API listed my upload (re2-landing-zone.png).
- Why: the documents read reaches for the real cloud in mock mode. The tab's own comment says the file browser `portal/src/components/kb/LandingZoneBrowser.tsx` "has ZERO consumers" (`portal/src/pages/admin/kb/LandingZoneTab.tsx:3-4`).
- Fix: give the documents read a mock answer, and render the existing browser in the tab with a link to make a share link. Size M. Repo: portal and middleware (mock)
- Ledger: new
- Fixed: 1 December, `ee985fa23`. On the mock an uploaded document syncs, is listed, is found in search by its text and can be deleted; the Documents tab reads the mock and says a refused credential in plain words; the Landing zone tab lists files; a runbook is no longer matched to a run on common words.

#### WB-43: Performance reviews sit in the knowledge base every agent reads, and a member can list them
- Severity: major
- Kind: trust
- Where: `GET /api/knowledge-base/documents`, member
- Evidence: OBSERVED. As the member, the call answered 200 with 14 documents, among them "Perf Review: Layla Hassan, Q1 2026" and two more named reviews (titles and source addresses, not text). The knowledge base describes itself as "Org docs, ADRs, postmortems, perf reviews; every Work agent reads this one". I could not test whether an agent's answer quotes them, because mock answers are canned.
- Why: the route is mounted with a tenant check and no role check (`middleware/src/index.ts:339`, `middleware/src/routes/knowledge-base.ts:27`).
- Fix: gate the listing like the Knowledge page, and keep personal reviews out of the shared base or filter retrieval by reader. Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `d65991603`. Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.

#### WB-44: Nothing uploaded can be deleted, and the ingest pages are closed to a role the API serves
- Severity: minor
- Kind: missing
- Where: /admin/knowledge, /admin/ingest/*
- Evidence: READ and OBSERVED. `middleware/src/routes/kb-admin.ts` can revoke a share link and delete a registry entry, but has no route to remove a landing-zone file or a document. The org leader reads the ingest and registry APIs (200) while the ingest pages open for hr-admin only (`portal/src/App.tsx:893`).
- Why: as cited.
- Fix: add a delete for landing-zone files, and make the page gate match the API. Size M. Repo: portal and middleware
- Ledger: new
- Fixed: 1 December, `ee985fa23`. On the mock an uploaded document syncs, is listed, is found in search by its text and can be deleted; the Documents tab reads the mock and says a refused credential in plain words; the Landing zone tab lists files; a runbook is no longer matched to a run on common words.

#### WB-45: Modals used for feature surfaces in this area
- Severity: minor
- Kind: rule
- Where: several pages
- Evidence: OBSERVED for one, READ for the rest. "+ New Target" on /admin/ingest/crawl opens a 560×569 dialog "New Crawl Target" holding the whole form (kn-02-newtarget.png). Other library `Modal` uses in scope:
  - `portal/src/pages/work/QueuePage.tsx:486` ("New run") and `portal/src/pages/work/AssignJobModal.tsx:50`
  - `portal/src/pages/admin/kb/ProvisionModal.tsx:56`
  - `portal/src/pages/admin/AgentProjectsPage.tsx:632`
  - `portal/src/pages/capabilities/GuardrailsPage.tsx:403`
  - `portal/src/pages/observability/CalibrationPage.tsx:596,773`
  - `portal/src/pages/observability/harness/HarnessHomePage.tsx:593`, `RunDetailPage.tsx:744`, `CompareRunsPage.tsx:628`
  - the two "save as test case" dialogs (`InvocationDetailPage.tsx:425`, `DriftPage.tsx:497`)
  - `portal/src/pages/local-compute/PairMachineDialog.tsx:182`
- Why: each wraps a create, edit or picker form in a dialog.
- Fix: move each into the page layout. Size L. Repo: portal
- Ledger: new
- Not modals, and fine: accept and reject of a proposal, the new-runbook form, "Propose restoring it", the share-link form, bot mission and guardrail edits, and the delete confirmation.
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### WB-46: The org leader sees eight failed jobs and no way to requeue them, though the server allows her
- Severity: major
- Kind: missing
- Where: /iq/work/queue, "Failed (DLQ)" filter, org-leader
- Evidence: OBSERVED. Her failed rows carry only "open". `POST /api/work/jobs/job-inf-maint-4/requeue` as the org leader answered 201. As the SME the Requeue button is present and works (toast "Back on the queue").
- Why: the page shows the button only to holders of the computer-management capability (`portal/src/pages/work/QueuePage.tsx:64,423`); the server also admits the org leader, the requester and the initiative's steward (`middleware/src/routes/work.ts:360-365`).
- Fix: gate the button on the server's rule. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `4c8eb6eee`. An assignee edits their own item and a contributor posts in their initiative's discussion; runs in flight show on Runs and can be cancelled with the hold released; the Inbox counts only what the reader can decide and lists recent answers; the org leader requeues failed jobs from the page.

#### WB-47: Raw ids, jargon and three date styles on the Queue, job and crawl pages
- Severity: minor
- Kind: content
- Where: /iq/work/queue, /iq/work/:jobId, /admin/ingest/crawl, /admin/knowledge/registry/:id
- Evidence: OBSERVED. The filter is named "Failed (DLQ)". A job page reads "Queued by u-vera (requeue of job-inf-maint-4)". The crawl list shows "target-mock-…" and cron strings. Ingestion jobs print "Manual sync from portal at 2026-11-30T22:36:00.805Z". Dates appear as "11/30/2026, 5:38:48 PM", "Nov 30, 2026, 05:36 PM" and "2h ago" on neighbouring pages.
- Why: ids and raw timestamps rendered where names and one date format exist.
- Fix: show people by name, call the filter "Failed", and use the library's date format. Size S. Repo: portal
- Ledger: new

#### WB-48: Compare shows "No radar data" for any people selected
- Severity: major
- Kind: broken
- Where: /iq/scores to /iq/scores/compare, org-leader
- Evidence: OBSERVED twice, with three and with two people from the top of the leaderboard. The page reads "Compare 3 people. No radar data found for the selected people. Scores may not have been computed yet." `GET /api/scores/radar?ids=…` answered `[]` (sc-03-compare.png).
- Why: the mock's radar readers return nothing (`middleware/src/providers/aurora.ts:1379-1383`).
- Fix: build the mock radar from the same fixture as the leaderboard. Size S. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-49: Per-person scores are leadership-only on the pages but readable by every role through the graph API
- Severity: major
- Kind: trust
- Where: `GET /api/graph/people/:id`, `GET /api/graph/entities`, member
- Evidence: OBSERVED. As the member, `/api/scores` answered 403. `/api/graph/people/p-002` returned `influenceScore 0.9582` for Vera Green, which is her 96 on the leaderboard, and `/api/graph/entities` returned the figure for all 59 people.
- Why: READ by a sub-agent: the graph routes are open to every role (`middleware/src/routes/graph.ts:25`), and the portal only hides the field in some places.
- Fix: drop the field from graph answers for roles without leaderboard access. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `d65991603`. Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.

#### WB-50: No score can be traced to the work behind it
- Severity: minor
- Kind: missing
- Where: /iq/scores, /iq/scores/compare
- Evidence: OBSERVED and READ. `GET /api/scores/p-002` returns numbers only, `scoredAt null` (the page's "never updated"), and 0.5 for collaboration, velocity and quality. No Scores page links to a run, work item or document. READ by a sub-agent: contributions drop their project and decision ids (`middleware/src/providers/aurora.ts:1067`) and are empty on the mock.
- Why: scores are stored constants on the mock (`middleware/src/mock/people-scores.ts:37`).
- Fix: return the contributing items with ids, link them from the person card, and seed a scored-at time. Size M. Repo: middleware and portal
- Ledger: new

#### WB-51: The floating Compare button sits over the footer bar
- Severity: polish
- Kind: rule
- Where: /iq/scores, 1440×900
- Evidence: OBSERVED. With people ticked, "Compare 3" is a fixed button occupying 840 to 868px; the footer starts at 855px (sc-02-fab.png). READ by a sub-agent, not re-verified: four inline styles in `portal/src/components/scores/` (`Leaderboard.tsx:66`, `CompareDeltaTable.tsx:37,66`, `PersonDetailCard.tsx:109`).
- Why: `portal/src/pages/ScoresPage.tsx:306-312` uses `fixed bottom-8 right-8 z-[100]`.
- Fix: put Compare in the table's header actions. Size S. Repo: portal
- Ledger: new

#### WB-52: Observability calls itself live, but its numbers do not move with traffic
- Severity: major
- Kind: trust
- Where: /admin/observability/*, org-leader
- Evidence: OBSERVED. I saved 26 of its API answers, then ran a bot four times ($0.36), invoked two agents four times and loaded many pages, then saved them again.
  - Unchanged: the Overview totals (335 invocations, 14 errors), Cost ($0.402 across 335), per-agent metrics, drift, memory statistics, tool latency, guardrail rules, harness and calibration runs.
  - Same rows with times sliding along the clock: the invocation list, quality, interventions, memory events, tool errors, traffic.
  - Moved: only the Authorization Log (67 to 146 entries).
  - None of the 19 pages carries a demo-data mark. The Overview says "Live from AgentCore Runtime, not a static list", and Runs says "Live · last 50 invocations · 5s refresh".
- Why: the pages read fixtures; the mock's own traffic is not fed into them.
- Fix: mark the fixture pages as demo data, or feed mock invocations and run costs into the summary, invocation and cost reads. Size M. Repo: middleware (mock) and portal
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-53: An alarm fires by itself ten minutes after the mock starts
- Severity: minor
- Kind: content
- Where: /admin/observability/oncall and Overview
- Evidence: OBSERVED. The alarm went from "All signals within thresholds" to "Oldest pending approval 14m old (warning > 10m)" with nobody acting, and the Overview showed "Alarms 1 firing".
- Why: the seeded pending approval ages from process start.
- Fix: seed the approval inside the threshold, or anchor its age. Size S. Repo: middleware (mock)
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### WB-54: A member's "Runs on your machines" opens a lock page
- Severity: minor
- Kind: dead-end
- Where: /iq/computers, member
- Evidence: OBSERVED. The header link and the section's "Runs" tab both go to `/iq/runs?executor=local`, which shows "Workspace runs needs sme, program-owner, org-leader or hr-admin".
- Why: READ by a sub-agent: the links have no role filter (`portal/src/pages/computers/ComputersPage.tsx:229`, `portal/src/pages/iq/iqSubNavCatalog.ts:89-93`); the route is gated at `portal/src/App.tsx:657-661`.
- Fix: hide both for members, or point them at the machine's own History tab. Size S. Repo: portal
- Ledger: new

#### WB-55: "Pair a machine" assumes a developer's laptop, and a second pairing on one computer silently replaces the first
- Severity: minor
- Kind: missing
- Where: /iq/computers; not pressed, by rule
- Evidence: READ by a sub-agent.
  - The dialog (a modal) reads the person's machines, then mints an eight-character code valid ten minutes (`POST /api/local-compute/pair/start`, `middleware/src/routes/local-compute.ts:225-234`).
  - It tells the person to run `node tools/local-compute-worker.mjs --pair <code> --base <origin>` from a checkout of the repository (`portal/src/pages/local-compute/PairMachineDialog.tsx:40-47`). The worker needs the `claude` command and a recent Node, and checks neither.
  - The worker writes one token file per computer and overwrites it on the next pairing (`tools/local-compute-worker.mjs:108,448`).
  - Member, SME, org leader and hr-admin may pair; the program owner may not.
- Why: as cited. The owner knows the token file is shared; it has no ledger row.
- Fix: state the prerequisites in the dialog, and warn before replacing an existing token. Size S for the text, M for named profiles. Repo: portal and tools
- Ledger: new

#### WB-56: "Start a lab machine" and Stop act on one click, with no cost, initiative or confirmation
- Severity: minor
- Kind: missing
- Where: /iq/computers; not pressed, by rule
- Evidence: READ by a sub-agent. The button sends `POST /api/devbox/boxes {}` at once (`ComputersPage.tsx:140-150`); the server registers an empty record owned by the caller with no initiative (`middleware/src/routes/devbox.ts:594-625`). Nothing runs or costs until a shell or task is sent; an idle machine is stopped after 20 minutes. Stop is one click with no confirmation (`ComputersPage.tsx:131-138`) and anyone who can see a machine can stop it. A stopped row cannot be removed or renamed from the page.
- Why: as cited.
- Fix: ask for the initiative and show who pays before starting, confirm Stop, and add Remove. Size M. Repo: portal
- Ledger: new

#### WB-57: Smaller gaps on Computers
- Severity: minor
- Kind: missing
- Where: /iq/computers
- Evidence: READ by a sub-agent.
  - Unpair is invisible until hover (`ComputersPage.tsx:193-203`), and unpairing loses the machine's run history from the page.
  - A machine cannot be renamed, so two laptops with one hostname look the same.
  - The program owner's empty state says "ask a platform operator to pair one for you", which cannot help: a machine is visible only to the person who paired it.
  - The empty state shows during loading (`:236`).
  - A `?computer=` link that matches nothing renders an empty page.
- Why: as cited.
- Fix: show Unpair at rest, add rename, correct the program owner's text, wait for loading. Size S each. Repo: portal
- Ledger: new

#### WB-58: At phone width the Runbooks module and Prompt Studio are unusable
- Severity: major
- Kind: consistency
- Where: /iq/runbooks, /iq/runbooks/:id, /iq/runbooks/proposals, /iq/runbooks/obstacles, /iq/prompts; org-leader, 390×844
- Evidence: OBSERVED twice. On the Runbooks pages a 220px rail stays open and the content starts at 280px: the page title is 65 to 86px wide and text wraps a word per line. In Prompt Studio the prompt body is 61px wide and prints one character per line (sheet-ph-1.png, sheet-ph-2.png). Lesser: the Agent library's columns shrink to one or two letters, and Knowledge's count wraps over seven lines. The other 14 pages had no sideways scroll; Runs turns its rows into cards.
- Why: the section and list rails do not collapse below a breakpoint.
- Fix: collapse the rail to a drawer at phone width, as the Automate pages do with their tab strip. Size M. Repo: portal or ui-components
- Ledger: new

#### WB-59: Leftover files, unused components and a markup warning
- Severity: polish
- Kind: tests
- Where: repository and /iq/runbooks/:id
- Evidence: OBSERVED and READ. Two editor backup files are tracked: `portal/src/pages/iq/iqSubNavCatalog.ts-E` and `iqSubNavFormat.ts-E`. `RunBriefPanel.tsx` and `BriefSkills.tsx` in `portal/src/pages/runbooks/` are imported nowhere. Runbook pages log "<div> cannot be a descendant of <p>" from `RunbooksListFrame`. The drop page has no h1 and prints its list of file types twice.
- Why: leftovers.
- Fix: delete the two files, wire or remove the two components, fix the nesting. Size S. Repo: portal
- Ledger: new

### Re-checked
Each from a fresh session.
- WB-14: confirmed. Sessions says "AgentCore Memory is not configured (MEMORY_ID unset)"; Memory shows "100 events in last 24h · 45 cold sessions".
- WB-15: confirmed. Browser opens on a banner naming a stale profile id and `middleware/.env.aws`; Guardrails says "View-only. Mutation API not yet available."; Capabilities still carries "Prompts moved to Prompts…".
- WB-18: confirmed. The Work Overview shows "Assessment scorer" and "Assessment drafter" tiles at 0 runs, and `GET /api/agents` lists both for a Work session.
- WB-19: confirmed. Capability Events is empty; Code Interpreter shows 2 active and 0 terminated sessions; Per-Agent Metrics shows "—" for tokens on six agents; the registry shows "—" for Documents and Last sync on three rows.
- WB-20: confirmed. As hr-admin the Overview's `GET /api/capabilities/guardrail/metrics?hours=6` answered 403.
- WB-22: confirmed. "3 of 3 knowledge bases" above "2 knowledge bases • 14 documents indexed • 1 need attention".

### Already known
- U-1: the "Demo data" mark is still the whole cost cell for governed runs; queue-job rows on the same list show "$0.03".
- WB-1 and WB-3 (first pass): seen again on bot runs; the run page labels its change with a UUID and its two reads of `/api/runs/job%3A…` answer 404.
- WB-2 (first pass): seen again; the org leader's link from a bot run to its change ends at a 403.
- WB-21 (first pass): seen again; a second sign-in by the same person ended my earlier session each time.
- WB-24 (first pass): "never updated" on Scores comes from `scoredAt null`.
- CI-8: related to WB-33; bot writes reach the search index under the Pipelines tenant only.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Bots: create, edit, pause, resume, run now, delete | org-leader; program-owner and SME for scope; member through the API | walked | scheduled firing not waited for |
| A bot run's cost and where it shows | org-leader | walked | bot Runs tab yes; list and header no; personal spend yes |
| Runbooks: read, history, runs, accept, reject, retire, restore, write from an obstacle | org-leader; SME for one decision; five roles through the API | walked | merge and "Suggest an edit" not tried |
| Does a runbook reach the next run | org-leader | walked for seeded runbooks | read in the run's brief; outcome fixed on the mock |
| Knowledge: share link, drop page, sync, documents, search | hr-admin; anonymous visitor; member through the API | walked | crawl run not started |
| Queue and failed view: requeue | org-leader, SME | walked | cancel not observable on the mock |
| Scores: compare with people selected | org-leader; member through the API | walked | cohorts not exercised |
| Observability: reaction to traffic | org-leader | 26 API reads before and after; 19 pages checked for "live" and demo marks | page actions not pressed |
| Computers: pair and start a lab machine | member for one link | read only | by rule |
| Phone width, 390×844 | org-leader | 21 pages first render | no flows walked |
| Modals | org-leader, hr-admin | two opened; the rest read from source | |
| Re-checks WB-14, 15, 18, 19, 20, 22 | org-leader, hr-admin | walked | all confirmed |

### Not covered
- Bots: a firing on schedule, the over-budget confirmation for a single run, and the "essential" flag.
- Runbooks: merging proposals, "Suggest an edit", pinning a runbook to a work item, and one full pass of the loop from obstacle to accepted runbook to next run (my proposal had lint errors and could not be accepted). The restore I filed was left undecided because it needs the owner or a second org leader.
- Knowledge: starting a crawl, the crawl history, storage and schedule pages beyond first render, provisioning a knowledge base, and whether an agent's answer can quote a performance review.
- Queue: cancelling a queued or running job (nothing stays in those states on the mock), the Findings actions, "New run" and "Assign to agent".
- Scores: the Cohorts page and the scoring explanation panel.
- Observability: approving or denying an approval, calibration and harness runs, and saving a test case.
- Computers: nothing pressed and no worker started, by rule.
- Phone width: other roles, and any flow beyond first render.
- The mock's attempt to reach the real cloud from the Documents tab was not traced beyond the error text.
