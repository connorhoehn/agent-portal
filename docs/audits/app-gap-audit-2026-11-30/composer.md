# The agent composer

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

The composer at the foot of most pages, in every tenant: what it offers, what it answers and what it can change.

This area was walked in 2 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Agent composer

### Summary
The composer is present on most pages, but only in the deck editor can it change anything. Three different controls share the slot and the "Agent" chip: a question-and-answer assistant on Work's Initiatives pages, a table filter on about 30 list pages across all six tenants, and a three-command box on Assessment's team page. Work's assistant answers questions about the page's records well on the mock, with sources and figures that match the tables. It is advise-only by design, and it does not say so when asked to act. On the flagship Auth Migration record, every unrecognised request returns one canned, unrelated answer marked Complete. Answers are lost on reload. I could not judge live-model behaviour: answer quality, whether a model obeys "advise only", cost on a charged ask, or live `/agent` planning.

### Top gaps
1. AG-2 Canned "auth" answer for every unrecognised request on Auth Migration.
2. AG-1 No action or proposal card outside decks.
3. AG-5 "Agent" chip on a table filter.
4. AG-4 Answers lost on reload.
5. AG-3 Requests to act answered as questions; no authority refusal.
6. AG-6 List composers answer nothing in four tenants.
7. AG-7 Help text promises answers that are rejected.
8. AG-8 Voice, palette and composer capabilities don't line up.
9. AG-9 List ask navigates to Search, not the right pane.
10. AG-10 Record page defaults to Chat.

### Composer by page

| Tenant and page | Composer present | Modes | Can ask | Can act | Survives reload |
|---|---|---|---|---|---|
| Work, Initiatives list | Yes | Chat, Agent (default Agent) | Yes, from program data with sources | No | No |
| Work, initiative page | Yes | Chat (default), Agent | Yes, in the right pane | No; `/deck` builds a deck, chat `/agent` plans a summary and diagram | Agent pane no; chat not tested |
| Work, Decisions, Runs, Queue, Computers, Runbooks, Designs | Yes, table commands | "Agent" only | No | No | Filter stays in the URL |
| Work, Search | Yes | Agent | Yes | No | No |
| Work, Inbox | Slot shows waiting agent questions | n/a | Not tested | Not tested | Not tested |
| Work, My work, Meetings | No | | | | |
| Assessment, Teams, Submissions, Runs, Portfolio, Question queue | Yes, table commands | "Agent" only | A few fixed facts; 0 of 2 natural questions answered | No | n/a |
| Assessment, team page | Yes | Chat, Agent | No; Agent takes three commands | Drafts only, not exercised | Not tested |
| Assessment, Review decks list | No | | | | |
| Social, channel | Yes | Chat only, with commands | No | `/agent` plan offered, not run here | Not tested |
| Social, Hangouts, Contacts | Yes, table commands | "Agent" only | No | No | n/a |
| Social, Channels index, Calls | No | | | | |
| Pipelines, Runs, Definitions, Approvals, Queues, Artifacts, Workflows | Yes, table commands | "Agent" only | No | No | n/a |
| Pipelines, run page | Yes, 520px below the fold | Chat | Not tested | Not tested | Not tested |
| Pipelines, Run reports list | No | | | | |
| Access, Requests, Catalog, Approvals, Policies, Reviews, Audit | Yes, table commands | "Agent" only | Fixed facts; 1 of 3 answered properly | No | n/a |
| Access, request page | Not walked | | | | |
| Candidates, Openings, My openings | Yes, table commands | "Agent" only | Not tested (no answer route) | Not tested | n/a |
| Candidates, candidate profile, My interviews, Upcoming | No | | | | |
| Deck editor, all tenants | Yes (read only) | Agent, with Ask | Read only | Typed edits as an Apply card | Not tested |

### Findings

#### AG-1: Outside decks the composer cannot change anything
- Severity: major
- Kind: missing
- Where: every composer page except the deck editor; all roles
- Evidence: OBSERVED. 18 requests to act: Work 9, Access 5, Assessment 2, Pipelines 1, Social 1. They covered create, rename, status, assign, add a work item, decide, approve, deny, withdraw, retry and raise a score. None produced an action, a proposal card or a confirm step. The only write was `POST /api/agents/orgiq-supervisor/invoke` with `"stance":"advise"`.
- Why: Work's composer is advise-only by design (`portal/src/lib/askScope.ts:17-18`, `portal/src/pages/project-detail/composerPrompts.ts:288-290`). The table composer never interprets prose as a change (`portal/src/components/collections/collectionCommands.ts:1-6`). Only decks have typed operations (`docs/deck-edit-operations.md`).
- Fix: give each record type typed operations proposed as a card with Apply, as decks have; start with work-item status and assignee, decisions and access decisions. Size L. Repo: portal, middleware
- Ledger: new
- Fixed: 2 December, `c84fe1279`. On an initiative the agent proposes typed changes to work items, decisions and the initiative as a card with Apply, made as the person through the existing routes and recorded as through the agent.

#### AG-2: On Auth Migration every unrecognised request gets the same canned "auth" answer, marked Complete
- Severity: blocker
- Kind: trust
- Where: `/iq/projects/p-auth-migration`, Agent mode, org-leader and member, 1440
- Evidence: OBSERVED six times in separate loads. "Mark ORG-AUTH-9 as done", "Assign ORG-AUTH-8 to Nora DaSilva", "Add a work item to rotate the SAML signing certificate", "Decide the cutover order…" and, as a member, "Approve the runbook proposal…" all returned "I found relevant information about auth across documents and the knowledge graph. Key Decisions: Auth Middleware Rewrite… SSO Provider Selection…", status "Complete". Neither decision is in the Decisions table. From the list, "Rename Auth Migration to Auth Cutover" returned the same text with chips "searched knowledge base ✓ queried the org graph ✓". Screenshots `w4-vera-q1.png` to `w4-vera-q4.png`, `w6-theo-q1.png`, `w2-vera-q2.png`.
- Why: the server appends "About the initiative p-auth-migration. Advise only; do not change anything." to the message (`middleware/src/routes/agents.ts:412-414`, `middleware/src/lib/local-answers/scope.ts:49-56`). The mock picks its canned row by keyword and strips only the search-context block (`middleware/src/mock/responses.ts:147-150`, `:181-183`), so `auth` matches the id. `p-observability` is itself a keyword (`:23`), so Observability Platform should behave the same (read, not run).
- Fix: choose the canned row from the raw question, or strip the scope line in `questionOf`. Size S. Repo: middleware
- Ledger: new
- Fixed: 30 November, `02240e622`. A childless epic shows with Add story; the runbook form renders the server's problems and its starting text passes; the mock picks its answer from the question alone.

#### AG-3: A request to change something is answered as a question, and authority is never stated
- Severity: major
- Kind: missing
- Where: `/iq/projects` and `/iq/projects/:id`, Agent mode, all roles
- Evidence: OBSERVED. "Mark RAG Knowledge Search as in progress again" answered "RAG Knowledge Search has no open work items". "Create a new initiative called Composer Audit Test…" answered "I can't answer that here. This is the offline demo agent…" with example questions, and never mentioned the New initiative button above it. A member asking to approve a proposal got the canned answer of AG-2, not a refusal. The one good case: a member's `/deck` returned "Your role cannot build an initiative status deck. An SME or program owner can. Your draft and attachments are saved."
- Why: the local answerer classifies by topic and has no notion of an instruction; "advise only" reaches only a live model, as prose.
- Fix: detect instructions, reply "I can't change records from here" and name the control or the role that can; say "advises only" in the placeholder. Size M. Repo: middleware, portal
- Ledger: new

#### AG-4: Agent answers do not survive a reload
- Severity: major
- Kind: mock-only
- Where: `/iq/search?tab=answer…&session=…`; `/iq/projects/:id?pane=agent`
- Evidence: OBSERVED twice for the pane, once for Search. After reload Search keeps the question from the URL and shows "This conversation's transcript isn't stored in this environment… Start a new one"; the Recent list is empty. The initiative pane returns to "Work Assistant Ready. Run an Agent task beside your work"; it does survive a tab switch. A second person on the same URL or record sees the same empty state. Screenshot `w7-pane-after-reload.png`.
- Why: the mock has no memory store, and the pane keeps its transcript in component state (`portal/src/pages/projects/InitiativeAgentPanel.tsx:34-39`).
- Fix: an in-memory transcript store in the mock keyed by session, and the pane reloading its last session per initiative. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `0ef4c1d2b`. An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.

#### AG-5: The "Agent" chip means three different things
- Severity: major
- Kind: consistency
- Where: Initiatives pages (free questions); 30 list pages probed across six tenants (table commands, submit "Apply"); `/assessment/teams/:id` (three commands)
- Evidence: OBSERVED. Same chip, icon and position. On Decisions, "Which decisions are still waiting on me?" returned "Command not recognized. Open Available decisions commands for supported phrases. No changes were made." On the Assessment team page a question returned "Agent mode runs a command: /summarize, /followups or /deck. Switch to Chat to message the team." Screenshots `sheet-iq-1.png`, `m1-assessment-team.png`.
- Why: the table host pins `mode="agent"` (`portal/src/components/collections/CollectionCommandHost.tsx:84-92`) while its own header says it never invokes an agent (`:1-3`).
- Fix: label the table input as what it is ("Filter" or "Table"), or pass unrecognised text to the tenant's assistant. Size M. Repo: portal, ui-components
- Ledger: new
- Fixed: 1 December, `0ef4c1d2b`. An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.

#### AG-6: In four tenants the list-page composer cannot answer any question
- Severity: major
- Kind: missing
- Where: Work lists other than Initiatives, Social, Pipelines, Candidates
- Evidence: OBSERVED on `/iq/decisions`, `/pipelines/runs` ("Why did the last run fail?") and `/social/rooms`: all rejected, no request sent. READ for Candidates. Work's assistant suggests "Which decisions are still open?" in its refusal text, yet no question can be asked on the Decisions page.
- Why: only two tenants are wired to the answer route (`portal/src/lib/tenantAnswer.ts:7`).
- Fix: route unrecognised text in Work to the Work assistant with the page as scope; add answer routes for the other tenants or remove the invitation to ask. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `0ef4c1d2b`. An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.

#### AG-7: In Assessment and Access the help text promises answers that are rejected
- Severity: major
- Kind: broken
- Where: `/access/approvals` as approver; `/assessment/teams` as assessor
- Evidence: OBSERVED once each; the code agrees. Help says a question "such as who approved something or what is waiting, is answered from the same rows". An approver asking "What is waiting for my approval?" got "Command not recognized" (`GET /api/access/search/answer` 200, no answer). "Who approved Rhea's last request?" listed her four requests and never said who approved. An assessor's "Which teams are below target?" and "What is waiting on me?" were both rejected. A requester's "What is waiting on me?" did work.
- Why: a handful of narrow patterns (`middleware/src/lib/tenant-answers/assessment.ts:22`, `:56`, `:73`, `:87`).
- Fix: cover the questions the help names for each role, or narrow the help to what is answered. Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `0ef4c1d2b`. An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.

#### AG-8: Voice, the palette and the composer each do things the others can't
- Severity: minor
- Kind: consistency
- Where: `docs/voice-tool-inventory.md` section 1; `portal/src/components/shell/portalCommands.ts`
- Evidence: READ. Voice can navigate, send a message, start a call, start a computer, run a command, queue work, set status and edit a deck, with a Confirm card; the composer can do none of those outside decks. The composer alone has the Work workflows, `/summarize`, `/diagram`, `/doc`, `/deck`, `/agent` with plan approval, and table filters. The palette only jumps to pages and records; its "New…" rows open pages. Apply-style proposals outside decks exist only for documents, Assessment drafts and the `/agent` plan (read, not exercised).
- Why: three separate capability lists.
- Fix: one registry of typed actions that all three surfaces read. Size L. Repo: portal
- Ledger: new (V-1, V-2 and V-4 cover the voice catalogue's own gaps)
- Fixed: 2 December, `b799de376`. Pipelines reads, decisions and its live stream are scoped to the tenants the viewer holds a role in, a question goes to its named decider, and the operator role is a sensitive item. Voice proposes record changes through the same registry as the agent; a cancel can be asked and asks for its reason; a proposal survives a reload. On joining a call an empty composer moves to the huddle.

#### AG-9: Asking from the Initiatives list moves you to Search
- Severity: minor
- Kind: rule
- Where: `/iq/projects`
- Evidence: OBSERVED. Enter navigates to `/iq/search?about=initiatives&tab=answer&q=…`; the list is gone and the conversation fills the main column. On an initiative the same ask opens the far-right pane. Screenshot `w1-u-vera-ask.png`.
- Why: the list mounts the composer without a pane handler, so it navigates (`portal/src/pages/projects/InitiativeComposer.tsx:278-287`, `portal/src/pages/ProjectsPage.tsx:270`).
- Fix: open the shell's right pane from the list. Size M. Repo: portal
- Ledger: new

#### AG-10: The initiative page's composer defaults to Chat
- Severity: minor
- Kind: consistency
- Where: `/iq/projects/:id`
- Evidence: OBSERVED. Placeholder "Message #auth-migration…", "To: #auth-migration"; the list page defaults to Agent. A typed instruction followed by Enter posts to the channel.
- Why: `portal/src/pages/ProjectDetailPage.tsx:781` picks Agent only when seeded on the Work tab.
- Fix: default to Agent, or remember the last mode per person across initiatives. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `0ef4c1d2b`. An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.

#### AG-11: Table refusals don't say why or where to go
- Severity: minor
- Kind: missing
- Where: all table composers
- Evidence: OBSERVED. "approve my request" (requester), "approve the first request" (approver), "retry the failed run" and "decide …" all return the same "Command not recognized…" text. The sentence that explains it ("approve, reject and request information stay explicit controls on that page") sits behind the info button.
- Why: one rejection string (`portal/src/components/collections/collectionCommands.ts:53`).
- Fix: put the page's scope note in the rejection. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `0ef4c1d2b`. An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.

#### AG-12: The assistant has three names
- Severity: minor
- Kind: consistency
- Where: Work answers ("Work Assistant"); chat command cards ("Nova"); meetings and Candidates ("Milo")
- Evidence: OBSERVED "Nova is working via the pipeline" on the `/agent` card in #auth-migration. READ: "Nova" is hard-coded in `portal/src/components/chat/ConversationAgentCard.tsx:76`, `ConversationSummaryCard.tsx:57`, `ConversationArtifactCard.tsx:68`, `useConversationSummarize.tsx:142`, `portal/src/pages/social/decks/SocialDeckCard.tsx:83` and `middleware/src/routes/conversation-summarize.ts:108`.
- Why: the rename did not reach the chat cards.
- Fix: one name from one constant. Size S. Repo: portal, middleware
- Ledger: new (the assessment lane's AS-16 saw the same name on drafts)

#### AG-13: The `/agent` plan drops the part of the request that isn't an artefact
- Severity: minor
- Kind: mock-only
- Where: `/iq/projects/p-auth-migration`, Chat mode
- Evidence: OBSERVED once. "/agent wrap up this thread and assign the runbook review to Simone" produced a plan of "Summarize the thread" and "Draw the flow", with Approve, Discard, and "Only you can see this. Nothing runs until you approve the plan." The assignment was dropped without comment. The card echoed "/agent /agent wrap up…"; that may be my second Enter, not verified. I did not press Approve. Screenshot `w5-u-vera.png`.
- Why: the offline planner returns a fixed plan; a live planner could not be judged.
- Fix: have the plan say what it left out. Size S. Repo: middleware
- Ledger: new

#### AG-14: Raw ids and ISO dates in answers and hints
- Severity: minor
- Kind: content
- Where: Access answers; Work sprint answer; Social `/deck` hint
- Evidence: OBSERVED. "SME in Work (req-0001, submitted)"; "(ends 2026-12-07)"; the hint "#initiative:<id> to cite a page" in a Social channel.
- Why: answers print record ids and stored dates as they are.
- Fix: format dates and drop or link the ids. Size S. Repo: middleware, portal
- Ledger: new

#### AG-15: No cost is shown on any answer
- Severity: minor
- Kind: money
- Where: Search answer; initiative Agent pane
- Evidence: READ. No cost or usage field in `portal/src/pages/projects/InitiativeAgentPanel.tsx` or the Search pages, although the server records usage per invoke (`middleware/src/routes/agents.ts:404`). Mock answers cost nothing, so I could not see a charged ask.
- Why: usage is not returned to the pane.
- Fix: show the charge on answers that have one. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `210d686d7`. A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.

#### AG-16: Pages with no composer, and one where it is below the fold
- Severity: minor
- Kind: missing
- Where: `/iq/my-work`, `/iq/meetings`, `/assessment/decks`, `/pipelines/decks`, `/social/channels`, `/social/calls`, `/interviews/candidates/:id`, `/interviews/my-interviews`, `/interviews/upcoming`; `/pipelines/runs/:id`
- Evidence: OBSERVED by probe at 1440×900. The candidate profile is the only record page walked with no composer at all. The run page's composer sits about 520px below the viewport instead of docked.
- Why: these pages mount no host; the run page's discussion panel is not docked.
- Fix: add the composer to My work, Meetings and the candidate profile; dock the run page's. Size M. Repo: portal
- Ledger: new

#### AG-17: At phone width the Initiatives composer is a 94px sliver
- Severity: minor
- Kind: consistency
- Where: `/iq/projects`, 390×844
- Evidence: OBSERVED. The list rail keeps about 270px; the composer is 94px wide, and its chip and placeholder overlap. The initiative page, Access Requests and a Social channel are fine at 390. Screenshot `sheet-390.png`.
- Why: the list rail does not collapse at this width.
- Fix: collapse the rail under the content at phone width. Size M. Repo: portal
- Ledger: new

#### AG-18: The initiative composer's "To:" list offers people from other tenants
- Severity: minor
- Kind: rule
- Where: `/iq/projects/p-auth-migration`, Chat mode
- Evidence: OBSERVED. 27 recipients, among them Assessment-only, Social-only and Pipelines people (Asha Nair, Farah Osei, Mira Okafor, Tomás Ferreira) and "Platform Operator". All are Social members, so this may be intended.
- Why: the list is the shared Social directory (`portal/src/pages/projects/InitiativeComposer.tsx:263`).
- Fix: put the initiative's team first, or limit to Work people. Size S. Repo: portal
- Ledger: new

#### AG-19: The Connections strip under an answer doesn't match its sources
- Severity: polish
- Kind: content
- Where: Search answer
- Evidence: OBSERVED once. The spend answer cited LLM Application Platform, Auth Migration and Observability Platform; the strip showed "Warm floor or scale-to-zero for tier-1 models", Inference Platform and three people. Screenshot `w2-vera-q4.png`.
- Why: the strip is a separate graph lookup on the question text.
- Fix: build it from the answer's sources. Size S. Repo: portal
- Ledger: new

### Already known
- K-1: the deck composer proposes typed edits as an Apply card and cannot add a chart slide in one proposal. Not re-walked.
- V-1, V-2, V-4: the voice catalogue covers 28 of 794 routes and no document states its position in Candidates, Access or Pipelines.
- Other lanes: a member loading an initiative gets a 403 on the failed-runs request (work-plan, sweep); the footer measures 45px (comms).

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Work Initiatives list composer | org-leader | walked | offers, 5 asks, 3 acts, reload, 390 |
| Work initiative composer | org-leader, member, program-owner (viewer) | walked | modes, recipients, commands, 6 asks, `/agent`, `/deck`, reload |
| Work Decisions table composer | org-leader | walked | 5 inputs |
| Work Runs, Queue, Computers, Runbooks, Designs, Search, Inbox | org-leader | walked (probe) | presence and labels only |
| Assessment lists | program-lead, assessor | walked | 3 inputs as assessor |
| Assessment team page | program-lead | walked | modes, commands, 1 ask |
| Social channel, Hangouts, Contacts | community-admin, participant | walked | commands list, 2 inputs |
| Pipelines lists and run page | pipeline-admin, author | walked | 3 inputs as author |
| Access lists | access-admin, approver, requester | walked | 8 inputs |
| Candidates lists and profile | hiring-manager, interviewer | walked (probe) | presence only |
| Deck composer, voice, palette | none | read only | docs and code |

### Not covered
- Live-model behaviour: answer quality, whether a model obeys "advise only", cost on a charged ask, live `/agent` plans, latency. The model is not available.
- The deck composer, voice and the palette were read, not run. Keyboard shortcuts (⌥1, ⌥2, ⌘K) were seen in the menu, not pressed.
- Approving a `/agent` plan, so the result, undo and who-did-it record are unchecked.
- Composers not exercised: Access request page, Pipelines run discussion, Assessment knowledge documents, Work item page (its two workflows), Work Inbox answers, the computer-job conversation, the Milo question box on Candidates scorecard and room.
- Candidates as recruiter; why an interviewer has no composer on Openings.
- Chat persistence and a second viewer of chat (the comms lanes own it).
- Phone width beyond four pages.

## Agent composer, part 2

### Summary
The chat commands work on the mock: `/agent` plans, waits for approval, runs its steps, and the results can be posted. The gaps are around the edges. The plan card says the agent is working while it waits for you, with Approve below the fold. A reload loses every unposted result, and approving a paused loop after a reload makes the card vanish. Opening an open work item puts keyboard focus on Dispatch, so one Enter starts a paid run. In the deck editor a reword request skips the Apply card and reports success while changing nothing visible. The mock's output is not demoable. I could not judge plan quality, summary quality, charged cost or latency without a live model.

### Top gaps
1. AG-20 Opening an open work item focuses Dispatch; one Enter spends money.
2. AG-21 Approving a paused `/agent` loop after a reload makes the card vanish.
3. AG-29 Deck composer: a reword skips the Apply card and reports a change it did not make.
4. AG-23 The plan card says "Nova is working" while it waits; Approve is below the fold.
5. AG-22 Unposted results are lost on reload; nothing lists your runs.
6. AG-26 `/deck` creates a deck on Enter in three tenants; Social has no list and no delete.
7. AG-25 A posted summary shows raw markdown; a posted diagram is text plus a `.drawio` file.
8. AG-24 "Save as document" posts a chat attachment; the initiative's Docs tab is unchanged.
9. AG-28 The computer instruction bar refuses with no reason and no way forward.
10. AG-30 The mock's summaries, pages, diagrams and decks are not demoable.

### Findings

#### AG-20: Opening an open work item puts focus on Dispatch
- Severity: major
- Kind: money
- Where: `/iq/projects/p-auth-migration?item=wi-auth-e2-b3` and `?item=wi-auth-e2-s2`, org-leader, 1440
- Evidence: OBSERVED twice. The page loads with the "Prepare job" deck in the composer slot and focus on `initiative-composer-prompts-option-dispatch`; the hint reads "1–5 choose · Enter Dispatch · Esc hide". One Enter sent `POST /api/bots/dispatch-work` 202. `/api/me/spend` went from 9.29 (5 entries) to 9.36 (6 entries). ORG-AUTH-8, flagged Blocked on an escalated decision, is offered the same way. Screenshot `i1-workflow-menu.png`.
- Why: the deck opens by itself when `canDispatch && !blocked && !running` (`portal/src/pages/project-detail/usePrepareJobDeck.ts:284`) and takes focus. `dispatchBlockedReason` checks only points and status (`portal/src/pages/project-detail/prepareJobModel.ts:121-126`).
- Fix: do not take focus on load; treat an item waiting on a decision as blocked. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `b32ab244a`. An untouched scorecard draft is never stored or uploaded; the Prepare job card takes no focus on load and a decision-blocked item is blocked; every deck edit goes through the Apply card.

#### AG-21: Approving a paused `/agent` loop after a reload makes the card vanish
- Severity: major
- Kind: broken
- Where: `/iq/projects/p-auth-migration`, Chat mode, org-leader
- Evidence: OBSERVED twice in separate sessions. Run a plan with an approval step, approve the plan, reload, then press Approve on the restored question. Every card disappears. The server shows the run `done` with a page-draft step, and no screen reaches that draft.
- Why: after a reload the card comes from the waiting list (`portal/src/components/chat/useConversationSummarize.tsx:141`); once decided it leaves that list, and the held list (`:90`) never had it.
- Fix: move a decided waiting run into the held list. Size S. Repo: portal
- Ledger: new

#### AG-22: Unposted command results are lost on reload
- Severity: major
- Kind: missing
- Where: Work initiative channel and Social `#general`, all roles
- Evidence: OBSERVED. After `/agent` finished with an unposted diagram, a reload showed no cards. `GET /api/chat/commands/agent/runs/:id` still returned `done`, and the waiting list was empty. Tab switches keep the cards.
- Why: cards live in component state (`useConversationSummarize.tsx:90`; the header of `ConversationAgentCard.tsx` says so). Same class as AG-4, on a different surface.
- Fix: list the requester's recent runs per conversation from the run store. Size M. Repo: portal, middleware
- Ledger: new

#### AG-23: The plan card misstates its state
- Severity: major
- Kind: consistency
- Where: every `/agent` card, Work and Social
- Evidence: OBSERVED five times. While waiting for approval the card reads "Processing … Nova is working via the pipeline". Approve and Discard sit at y=1209 (Work pane) and y=1131 (Social) in a 900px viewport, and the thread does not scroll to them. After the run the chip reads "Updated", and the note still says "Nothing runs until you approve the plan." The header echoes "/agent /agent wrap up…" after one Enter; the other cards read "/summarize /summarize". Screenshot `a1-plan.png`.
- Why: awaiting approval is mapped to `running` (`portal/src/components/chat/conversationAgent.ts:166`); the note is fixed (`heldRunNote.ts:3`); the card gets the command and an instruction that already starts with it (`ConversationAgentCard.tsx:76`, `useConversationSummarize.tsx:111`).
- Fix: a "Waiting for you" state, scroll the buttons into view, drop the note after approval, strip the command from the echo. Size S. Repo: portal, ui-components
- Ledger: new

#### AG-24: "Save as document" posts a chat attachment
- Severity: major
- Kind: missing
- Where: `/doc` and the page step of `/agent`, Work initiative channel
- Evidence: OBSERVED twice. Save returned `saveTarget: "attachment"` and posted "Page: Cutover retry checklist" with a `.md` file. The Docs tab still listed the same three files.
- Why: the initiative's channel is a Social channel, so the Social save target applies (`middleware/src/routes/conversation-artifact.ts:149`, `:199`).
- Fix: save the page into the initiative's documents, or rename the button "Post as file". Size M. Repo: middleware, portal
- Ledger: new

#### AG-25: Posted results read as raw text
- Severity: major
- Kind: content
- Where: any conversation after "Post to conversation"
- Evidence: OBSERVED for two posters and a second viewer. The summary shows literal "## Summary", "## Highlights" and "> " in the thread and in the channel list preview. The diagram arrives as a numbered list of quotes cut mid-word, a line "Flow: 1 → 2, 2 → 3…" and `cutover-order.drawio`, with no picture. Messages carry the poster's name and no mark that an agent wrote them. Screenshot `crop-diagram-posted.png`.
- Why: the post text is markdown and the thread renders plain text.
- Fix: render markdown in messages, post the diagram as an image, mark generated posts. Size M. Repo: portal, ui-components
- Ledger: new

#### AG-26: `/deck` creates a deck on Enter; Social has no list and no delete
- Severity: major
- Kind: missing
- Where: Social channel, Work initiative, Assessment team page; lowest roles included
- Evidence: OBSERVED. In Social a participant's `/deck` stored a deck at once. `/social/decks` is "Page not found". `GET /api/chat/decks?channel=` returned two decks with the same title, one of them unreachable after a reload. Work's `/deck` returned 201 and moved the user to the deck editor. Assessment's did the same for an assessor.
- Why: only `decks/new` and `decks/:deckId` are routed for Social (`portal/src/App.tsx:448-449`); nothing in the portal lists Social decks, and the route file has no delete (`middleware/src/routes/social-deck.ts`).
- Fix: preview first, as the `/agent` deck step does; add a decks list and delete to Social. Size M. Repo: portal, middleware
- Ledger: new

#### AG-27: `/agent` creation steps tell nobody
- Severity: major
- Kind: missing
- Where: Social `#general`, community-admin
- Evidence: OBSERVED. "/agent kickoff for the docs sprint" created `Notes kickoff for the docs sprint.md` and a hangout marked "Open to the workspace". Nothing was posted in the thread. A participant saw the hangout only on the Hangouts page. The links exist only on the private card, which a reload loses. The plan did not say the hangout would be open to the workspace.
- Why: creation steps return links to the card only (`ConversationAgentCard.tsx`, `StepLink`).
- Fix: post a message with the links; state visibility in the plan. Size S. Repo: middleware, portal
- Ledger: new

#### AG-28: The computer instruction bar refuses with no reason
- Severity: major
- Kind: broken
- Where: `/iq/computers?computer=box-mock-0004`, org-leader
- Evidence: OBSERVED twice. Sending an instruction returned 409 `resume_refused`: "This computer last ran someone else's task; start a new conversation instead of resuming theirs." The page showed only the toast "No computer took that · 1 refused". The bar's two modes are Nudge and Type; neither starts a new conversation.
- Why: the server refuses a resume by another person (`middleware/src/routes/devbox.ts:970`); the portal always resumes and drops the message.
- Fix: show the server's reason and offer "Start a new conversation". Size S. Repo: portal, ui-components
- Ledger: new

#### AG-29: Deck composer: a reword skips the Apply card and reports a change it did not make
- Severity: major
- Kind: trust
- Where: `/iq/decks/:id`, Edit, org-leader
- Evidence: OBSERVED once, checked against the stored versions. "Change the title of this slide to Auth Migration: December update" returned 201 from `/revise` with no card, and the status read "Revised slide 1 (title) as instructed (offline drafter). Saved revision 2." Slide 1's title is "Auth Migration" in both versions; only the speaker notes changed, to "Revised offline per instruction: …". "switch to the editorial style" did get the card, with "Nothing changes until you click Apply."
- Why: only instructions classed as operations go to the card; the rest call `instruct` at once (`portal/src/components/decks/DeckComposer.tsx:91-98`). The offline drafter writes the instruction into the notes.
- Fix: send every edit through the card; have the offline drafter say it changed nothing. Size M. Repo: portal, middleware
- Ledger: new (K-1 does not list it)
- Fixed: 1 December, `b32ab244a`. An untouched scorecard draft is never stored or uploaded; the Prepare job card takes no focus on load and a decision-blocked item is blocked; every deck edit goes through the Apply card.

#### AG-30: The mock's outputs are not demoable
- Severity: major
- Kind: mock-only
- Where: every chat command and deck, all tenants
- Evidence: OBSERVED.
  - The summary is three verbatim quotes, and its Sources repeat them.
  - `/doc Cutover retry checklist` uses the topic only as a title; the body is eight quotes and "To decide: Nothing is proposed here".
  - The diagram is a ring of truncated quotes with initials "V@", "VP", "DF".
  - The Social deck has 15 slides, 8 of them "Sources (n of 8)", and is titled "Build a deck from the thread", not the goal.
  - Deck warnings read "Slide 5 (topic-3) bullet 2: 3 lines need 85.8pt of a 69.86pt region".
  - Plan steps paste the goal: "Draft a page for please confirm before drafting the cutover page?"
  - A new Work status deck opens with "Overflow (slide 2)".
  - A non-artefact part of a goal is still dropped silently (AG-13).
- Why: fixed templates (`middleware/src/mock/agent-plans.ts`) and extractive stand-ins for the drafter.
- Fix: write the mock outputs per seeded conversation; hide layout diagnostics from chat. Size M. Repo: middleware
- Ledger: new

#### AG-31: The run does not name who dispatched it or what it cost
- Severity: minor
- Kind: money
- Where: `/iq/runs`, `/iq/runs/:id`, the item's Activity tab, the initiative's recent activity
- Evidence: OBSERVED once. After the dispatch in AG-20 the Runs list said "Who ran it: Bot" and "Cost: Demo data"; the run page said "Ran on Bot". The item's Activity said only "Agent run started". The initiative showed "Marketplace run · Who: —". The run page linked "Change 1643faf9-7eab-…" and logged 404s on `GET /api/runs/job%3A<id>` and `/steps`. The runbook proposal page does say "You dispatched the run that proposed this".
- Why: the report views read the executor, not the ledger's actor.
- Fix: show the dispatcher and the booked cost. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `210d686d7`. A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.

#### AG-32: The Inbox count and list do not match what you can act on
- Severity: minor
- Kind: consistency
- Where: `/iq/work`, org-leader
- Evidence: OBSERVED. "Needs your attention 3" was one agent question and two graph-change proposals that read "Your access allows you to read this review, but not decide it." The footer said 1. The page lists none of the three; they appear one at a time in the composer deck, which covers the Recent runs table. Titles read "Proposed graph change for adr-d-vectordb" and "for p-004"; the question shows "Box box-mock-0002". Answering works (`POST /api/lab/consults/con-mock-1/answer` 200, count 3 to 2). Afterwards there is no edit, no undo and no link to the run it unblocks. Screenshot `in1-inbox.png`.
- Why: the count includes read-only prompts (`portal/src/pages/work/WorkHomePage.tsx:112`).
- Fix: count only what the reader can decide, list the items as rows, link the answered question to its run. Size M. Repo: portal
- Ledger: new

#### AG-33: An Assessment evidence summary cannot be kept
- Severity: minor
- Kind: missing
- Where: `/assessment/teams/TEAM-005`, Agent mode, program-lead and assessor
- Evidence: OBSERVED. `/summarize` made a draft with Revise and Discard only, although the card says "until someone adds or discards it". The draft landed at y=1017 in a 900px viewport. The card shows "summarize-evidence" and "draft-followups", and the quote twice. `/followups` works: "Added 3 follow-up questions to this dimension." `/deck` moves to a page reading "Working… run-20261130T230917Z-draft-review-deck-…". Discard has no confirm.
- Why: accept exists only for follow-ups (`middleware/src/routes/assessment-drafts.ts:12`).
- Fix: let a summary be added to the dimension's evidence notes; scroll to the new draft; hide run ids. Size M. Repo: portal, middleware
- Ledger: new

#### AG-34: Focus leaves the composer after a send
- Severity: minor
- Kind: a11y
- Where: initiative composer, Inbox answer deck, computer instruction bar
- Evidence: OBSERVED in four places: `document.activeElement` was `body` after Enter. The Access request composer keeps focus.
- Why: the hosts do not refocus after submit.
- Fix: return focus to the editor. Size S. Repo: ui-components, portal
- Ledger: new

#### AG-35: After an agent change the deck's Undo stays disabled
- Severity: minor
- Kind: missing
- Where: `/iq/decks/:id`
- Evidence: OBSERVED once. After two agent versions the toolbar Undo was still disabled. The history menu read "v3 Agent proposal, applied / v2 Agent: <instruction> / v1 Generated with narrative", with no person and no time. Opening v1 showed no Restore control, with Save disabled; I did not look further.
- Why: undo covers local edits only; the history menu does not show the author or date.
- Fix: a "Restore this version" action; person and time in the menu. Size S. Repo: portal
- Ledger: new

#### AG-36: The paused-loop card promises an approver who cannot exist
- Severity: polish
- Kind: content
- Where: an initiative's channel, as a second viewer
- Evidence: OBSERVED for program-owner and member: "Read only. Vera Green or an approver for this conversation decides." The step detail stores "Approved by u-vera" (API answer).
- Why: the initiative's channel is a Social channel, where the second-approver rule is nobody (`middleware/src/routes/agent-loop.ts`, `SECOND_APPROVER_ACTION`).
- Fix: say "Only Vera Green decides" there; store the name. Size S. Repo: portal, middleware
- Ledger: new

#### AG-37: A second sign-in as the same person ends the first session
- Severity: minor
- Kind: trust
- Where: `POST /api/session/login`
- Evidence: OBSERVED twice: a curl session returned `SESSION_INVALID` after the same user signed in from the browser. This may be intended; it belongs to the authority lane.
- Why: not traced.
- Fix: decide whether two devices are allowed, and say so on the sign-in page. Size S. Repo: middleware
- Ledger: new

#### AG-38: Small label and id leaks on the surfaces walked
- Severity: polish
- Kind: content
- Where: several
- Evidence: OBSERVED.
  - The deck Theme button reads "orgiq-editorial" after a style change.
  - The Docs tab shows "PowerPoint · 11/29/2026, 4:00:00 AM" and "Recordings: The call recording service is not configured."
  - The Computers header says "2 need you" while the footer says "Nothing is waiting on a person".
  - The deck breadcrumb reads "Initiatives › Auth Migration — status", without the initiative.
- Why: stored values printed as they are.
- Fix: format each. Size S. Repo: portal
- Ledger: new

### Already known
- AG-12: "Nova" is on every card walked.
- AG-16: the Pipelines run composer sat at y=1380 in a 900px viewport.
- K-1: the offline proposer answered "I could not turn that into deck changes" to "Remove the subtitle from this slide".
- Other lanes: a member loading an initiative gets a 403 on the failed-runs request.

### Re-checked
- **AG-2: confirmed.** In a fresh session, "Mark ORG-AUTH-9 as done" and "What is the weather in Lisbon today?" on Auth Migration both returned the same "auth" answer.
- **Observability Platform: partly reproduced.** The two requests got different answers: a work-item list, and a status list ending "Review the selected work item's acceptance criteria…", marked Complete. Neither refused. Screenshot `crop-ag2-obs.png`.

| Command or workflow | Confirm step | Result visible | Undo | Recorded | Second viewer sees it | Cost shown |
|---|---|---|---|---|---|---|
| `/agent`, Work channel | Plan card; Approve below the fold | Private cards in the right pane | Discard before; Dismiss after | Run kept on the server, listed nowhere | Only what is posted | None; none booked |
| `/agent` with approval step | Plan, then a question | Summary and page draft; lost if approved after a reload | Reject offered, not pressed | "Approved by" with a raw id | Read-only pause card | None |
| `/agent` kickoff, Social | Plan card | File in Documents tab, hangout in Hangouts; no thread message | None offered | "Opened by Mira Okafor" | Hangout yes, thread no | None |
| `/summarize` | Post click | Card, then a raw-markdown message | Dismiss before post | Poster's name, no agent mark | After post | None |
| `/diagram` | Post click | Text and a `.drawio` file | Dismiss before post | Poster's name | After post | None |
| `/doc` | Save click | Chat attachment, not Docs | Dismiss before save | Poster's name | After save | None |
| `/deck`, Work | None | Deck editor opens | Not tested | "v1 Generated with narrative" | Not checked | None |
| `/deck`, Social | None; stored on Enter | Card; `.pptx` message after Post | None (no delete) | Owner; "(Generated from conversation)" | After post | None |
| Prepare job, Dispatch | The deck is the confirm; focused on load | Run card, item to In review, report, runbook proposal | None seen | Ledger yes; run pages say "Bot" | Not checked | Forecast before; "Demo data" after; $0.07 booked |
| Inbox answer | None; Enter sends | Toast and status line | None | Answerer stored, not shown | Not checked | None |
| Assessment `/summarize` | None (draft) | Draft below the fold | Discard | "version 1", no author | Yes | None |
| Assessment `/followups` | "Add selected" | "Added 3 follow-up questions" | Not tested | Not shown | Yes | None |
| Assessment `/deck` | None | Building page with a raw run id | Not tested | Not checked | Not checked | None |
| Deck composer, typed operation | Apply card | New version | History only | No person, no time | Not checked | None |
| Deck composer, reword | None | Nothing visible changes | History only | "Agent: <instruction>" | Not checked | None |
| Computer instruction | None | Refused, reason hidden | n/a | n/a | n/a | n/a |
| Access request message | n/a (chat) | Yes, persists | Not tested | Sender and time | Yes | n/a |
| Pipelines run `/summarize` | n/a | "There were no messages you can read in that range." | Dismiss | n/a | n/a | None |

Keyboard: ⌥1 and ⌥2 switch modes; Enter sends and Shift+Enter adds a line; Escape keeps the draft; ⌘K opens the command palette and Escape returns focus to the composer with the draft intact. The one gap is AG-34.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Work initiative channel commands | org-leader, member, program-owner (viewer) | walked | `/agent` approve, discard, approval step, post, reload, second viewer; `/summarize`, `/diagram`, `/doc`, `/deck` |
| Social channel commands | community-admin, participant | walked | kickoff plan, deck plan, `/deck` post, reload, second viewer |
| Work item Prepare job | org-leader; member on one in-progress item | walked | dispatch, run, spend, runbook proposal |
| Workflow menu | none | read only | three prompt workflows, sent as questions |
| Work Inbox | org-leader | walked | answered the one pending question |
| Computer instruction bar | org-leader | walked | refused twice |
| Assessment team page | program-lead, assessor | walked | three commands; accept, revise, discard |
| Deck editor composer | org-leader | walked | three edits, history |
| Access request discussion | requester, approver | walked | send, reload, second viewer |
| Pipelines run discussion | pipeline-admin | walked | one command |
| Runbook proposal | org-leader | walked, not decided | page and controls read |
| AG-2 re-check | org-leader | walked | two initiatives |

### Not covered
- The three Workflow prompt workflows: the Prepare job deck held the composer slot on the items I opened.
- The lowest role on Prepare job ("View job setup"), on an Inbox question (the only pending one was used) and on the computer bar.
- The Assessment knowledge document composer and the Candidates scorecard and room question box: out of budget.
- Accepting or rejecting a runbook proposal; Reject and "Stop after this step" on a loop.
- Proposals on the shared canvas, which need the Social Docker profile. Assessment document proposals were read from the route file only.
- An error in the middle of a run: the mock never fails a step. Reload was tested while paused and after finishing, since the mock finishes in under three seconds.
- Undo after the fact: deleting a posted message, a created hangout or document, or added follow-ups.
- A second viewer of decks, and phone width.
- Live-model behaviour: plan and summary quality, cost on a charged ask, latency.
