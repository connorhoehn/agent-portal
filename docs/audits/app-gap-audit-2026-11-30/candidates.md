# Candidates

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

The Candidates tenant end to end, walked as recruiter, interviewer and hiring manager, and as the candidate through the guest link.

This area was walked in 2 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Candidates

### Summary
The happy path works when driven through the pages: a recruiter can create an opening, fill its kit, add a candidate, assign a round, set a time and make a link, and the candidate's door works through to being admitted. Past that point the plain mock world cannot run a round, because the call button is disabled and it is the only way to start or end one. I finished the loop by API. The worst defect is in a feature the ledger records as built: opening a scorecard in a second browser erases the server-side draft. The stage machine still has a hole the first audit missed: nobody can reject a candidate before a first round has been held and scored. One of the three re-run walks (G3c) is red. The candidate's page on a phone cuts off the interview time.

### Top gaps
1. CA-1 Opening a scorecard in a second browser erases the saved draft, while the page says it is saved.
2. CA-2 Nobody can reject a candidate at Applied or Screening; the only exit is "Mark withdrawn".
3. CA-3 Without the media stack a round cannot be started or ended from any page, and the candidate is shown a disabled button explained in environment-variable names.
4. CA-4 With no scorecard in, the hiring manager cannot hold or reject either; an interviewer who never scores blocks the candidate.
5. CA-5 A seat that never scores owes the scorecard forever; the round stays "Scorecard due" after the candidate is hired.
6. CA-6 On a phone the candidate's "When" reads "Wednesday, D…": the interview time is cut off.
7. CA-7 Walk step G3c fails on re-run: the overdue reminder's once-only memory survives a mock reset.
8. CA-8 Candidate profile and opening pages are unusable at 390px; the list rail keeps two thirds of the width.
9. CA-9 Rescheduling twice keeps every interviewer's "Accepted" and tells the candidate nothing.
10. CA-10 The opening's read view says "Code pad" for a whiteboard round.

### Findings

#### CA-1: A second browser erases the scorecard draft
- Severity: major
- Kind: broken
- Where: `/interviews/rounds/:id/scorecard`, interviewer, any viewport
- Evidence: OBSERVED twice.
  - As Hugo in browser A I rated 3 and typed a note; the server draft was revision 15 with `ratings {c-oorcb1: 3}` and the note.
  - As Hugo in a fresh browser B the form showed "Not rated" and an empty note.
  - The server draft was then revision 17 with `ratings {}` and `notes {}`.
  - B still read "Your draft is saved for you alone until you submit." Screenshots `draftloss-A.png`, `draftloss-B.png`.
- Why: `portal/src/pages/interviews/ScorecardPage.tsx:77` saves the empty starting draft to local storage on mount, stamped now. Lines 101-105 read it back as "this browser's draft". `chooseDraft` in `portal/src/lib/interviewsPrivateNotes.ts:65-66` prefers it because it is newer than the server's copy, and uploads it.
- Fix: do not store or compare an untouched draft (take the local copy before the mount save, or ignore a local draft equal to the empty one), and add a two-context case to walk G2. Size S. Repo: portal
- Ledger: new. Row C-5 records server-side drafts as built and seen by walk G2, which only uses one browser.
- Fixed: 1 December, `b32ab244a`. An untouched scorecard draft is never stored or uploaded; the Prepare job card takes no focus on load and a decision-blocked item is blocked; every deck edit goes through the Apply card.

#### CA-2: Nobody can reject a candidate before a first scored round
- Severity: major
- Kind: missing
- Where: candidate profile "Move stage", debrief; recruiter and hiring manager
- Evidence: OBSERVED twice by API on Lucía Navarro (Screening).
  - Recruiter `POST /api/interviews/applications/app-g393z287/move` with `decline` answered 409 "Only a candidate with an offer can have it declined. Before an offer, the hiring manager rejects on the debrief."
  - Hiring manager `POST …/stage` with `reject` answered 409 "Nobody has interviewed this candidate yet…"
  - The profile menu at Applied offers only "Start screening…" and "Mark withdrawn".
- Why: `middleware/src/lib/interviews/stage-moves.ts:55-68` has screen, hire, decline (from offer) and reopen only. `middleware/src/lib/interviews/debrief/rules.ts:53-54,84` closes the decision at Applied and Screening. The seed has a candidate rejected at screening by the recruiter (`middleware/src/mock/interviews.ts:270`), a state the product cannot produce.
- Fix: a recruiter "Not moving forward" move from Applied and Screening, with a reason. Size S. Repo: middleware, portal
- Ledger: new (C-2 lists the four moves built; this one is absent)
- Fixed: 1 December, `76cf44f23`. A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.

#### CA-3: Without the media stack a round cannot start or end, and the candidate sees developer wording
- Severity: major
- Kind: mock-only
- Where: `/interviews/rounds/:id/room` (lead) and `/join` (candidate), 1440
- Evidence: OBSERVED twice.
  - "Join the call" is disabled for both sides. Its only explanation is a `title` attribute: "Calls need platform-api — the middleware returned no platformApiUrl (REALTIME_PLATFORM_PUBLIC_URL) and VITE_PLATFORM_API_URL is not set".
  - No visible text and no tooltip; the candidate's button carries the same string.
  - The interview stayed `ready`. After I started it by API the room showed "Did not take place" and no End control.
  - Screenshots `loop8-hugo-room-admitted.png`, `loop8-guest-join-disabled.png`.
- Why: the reason string is `portal/src/lib/conversationCallModel.ts:84`. The lead's join is the only start (`portal/src/pages/interviews/InterviewRoomPage.tsx:113-118`), and End lives in the call's footer.
- Fix: a visible plain sentence for both seats (the candidate's must not name settings), and a stand-in call or a "start without a call" control in the mock world. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December (ledger C-31). With no video calls each seat reads a sentence on the page that names no setting; the lead has Start without a call and then End interview in the room's header, and the candidate's disabled Join gives a plain reason. Walk piece C31-callsoff.

#### CA-4: With no scorecard in, the hiring manager cannot hold or reject
- Severity: major
- Kind: missing
- Where: `/interviews/candidates/:id/debrief`, hiring manager
- Evidence: OBSERVED. After the round ended with both seats owing, the debrief read "No scorecard is in yet. Decide once at least one interviewer has written theirs." and showed no decision control (`loop11-debrief.png`). The API listed advance, hold and reject all `allowed: false` with that sentence.
- Why: `middleware/src/lib/interviews/debrief/rules.ts:88` applies the scorecard test to every decision, not only advance.
- Fix: allow hold and reject with a reason when no scorecard is in. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `76cf44f23`. A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.

#### CA-5: A seat that never scores owes forever
- Severity: major
- Kind: missing
- Where: profile Rounds table, My interviews "Scorecards due", debrief
- Evidence: OBSERVED. Wen never scored; Amara advanced on Hugo's card alone and Greta marked hired. Afterwards the round was still `ended`, Wen's scorecard read `canSubmit: true`, and the hired candidate's profile row read "Scorecard due" (`n-rec-priya-hired-1440.png`).
- Why: nothing waives or reassigns a scorecard. The one reminder rings once after 24 hours (`middleware/src/lib/interviews/overdue.ts:49-62`) and goes only to the seat, never to the recruiter or hiring manager.
- Fix: a recruiter "waive this scorecard" with a reason, closing owed cards when the application closes, and a copy of the reminder to the recruiter. Size M. Repo: middleware, portal
- Ledger: new (C-17 covers the reminder itself)
- Fixed: 1 December, `76cf44f23`. A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.

#### CA-6: The candidate's interview time is cut off on a phone
- Severity: major
- Kind: broken
- Where: `/join` landing, guest, 390×844
- Evidence: OBSERVED twice. The "When" value shows "Wednesday, D…" (`n-guest-landing.png`). Measured: client width 104px, scroll width 266px, `text-overflow: ellipsis`, `white-space: nowrap`. The step row is clipped after "Camera" too.
- Why: `portal/src/pages/JoinPage.tsx:163-168` uses the library's `KeyValue`, which never wraps a value. `portal/src/pages/join/WaitingStep.tsx:102` uses the same row, so the waiting room is probably cut the same way (not measured).
- Fix: let the value wrap, or stack label over value at narrow widths, and add a truncation check to the door walk. Size S. Repo: ui-components, portal
- Ledger: new (C-11 says the door walk measures 390; it measures sideways scroll, not truncation)
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CA-7: Walk step G3c is red on re-run
- Severity: minor
- Kind: tests
- Where: `scripts/journeys/interviews/G3.mjs` step G3c
- Evidence: OBSERVED.
  - Re-running G1, G2 and G3 on my stack gave 22 passed, 1 failed: "FAIL G3c: locator.click: Timeout 30000ms exceeded."
  - The walk's own screenshot `G3c-wen-bell-1440.png` shows the overdue bell for the Coding round but none for the seeded Leadership round.
  - A hand repro after a reset (clock +26h, sweep) answered `rang: 0`.
- Why: the once-only set is module memory (`middleware/src/lib/interviews/overdue-sweep.ts:19`) and `/api/__mock/reset` does not clear it. Probable trigger (not isolated): the 60-second timer ticking while an earlier step holds the mock clock 8 days ahead, so the seeded round is rung before G3c.
- Fix: clear the set on mock reset. Size S. Repo: middleware
- Ledger: new (C-17 records G3 as seen)
- Fixed: 1 December, `76cf44f23`. A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.

#### CA-8: Candidate profile and opening pages do not fit a phone
- Severity: minor
- Kind: consistency
- Where: `/interviews/candidates/:id`, `/interviews/openings/:id`, recruiter, 390×844
- Evidence: OBSERVED. The list rail keeps its width (search box ends at x=247) and the content starts at x=288 in a column 78px wide. The name wraps and the "Applied for / Applied" and "Came from / Based in" pairs print over each other (`n-rec-profile.png`, `n-rec-opening.png`). No page-level sideways scroll.
- Why: not traced. The master-detail layout does not collapse its list rail at narrow widths.
- Fix: collapse the list rail behind a toggle below a breakpoint. Size M. Repo: ui-components
- Ledger: new

#### CA-9: Rescheduling keeps every acceptance and tells the candidate nothing
- Severity: minor
- Kind: missing
- Where: Upcoming "Change the time…", recruiter
- Evidence: OBSERVED by API. I moved Mateo's ready round 5 days out, then 12. The state stayed `ready`, Hugo's answer stayed `accepted`, and the link's expiry followed to the new time plus 24 hours. The only signal is a bell to the seats.
- Why: `middleware/src/routes/interviews/assignments.ts:223-239` writes the time and bells the lead and panel; nothing asks them again. Not sending email is by design.
- Fix: on a change of day, set seats back to "to accept" or ask them to confirm, and offer the invitation message again. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `76cf44f23`. A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.

#### CA-10: The opening's read view calls a whiteboard round "Code pad"
- Severity: minor
- Kind: content
- Where: `/interviews/openings/op-backend`, all roles
- Evidence: OBSERVED. System design reads "Code pad" under a column headed "CODE PAD"; the editor shows the same round working on "Whiteboard".
- Why: `portal/src/pages/interviews/OpeningPage.tsx:197` renders `padLine(r.type)`, which ignores `surface` (`portal/src/lib/interviewsKit.ts:121`).
- Fix: render the surface and head the column "Works on". Size S. Repo: portal
- Ledger: new

#### CA-11: Every page, the candidate's included, is titled "Work Portal"
- Severity: minor
- Kind: trust
- Where: all 47 swept routes and `/join`
- Evidence: OBSERVED. `document.title` was "Work Portal" on every page, including the candidate's invitation.
- Why: the static title in `portal/index.html:9`; nothing sets a per-page or per-tenant title. "Work" is another tenant's name.
- Fix: set the title per tenant and page; the candidate's page should name the interview. Size S. Repo: portal
- Ledger: new (app-wide; the shell lane may also report it)
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CA-12: Editing a candidate's details is a four-field form in a modal
- Severity: minor
- Kind: rule
- Where: candidate profile "Edit details…", recruiter
- Evidence: OBSERVED. One `role=dialog` with Name, Email, Current role, Based in, "Keep as it is", "Save details" (`n-rec-edit-details-1440.png`).
- Why: `portal/src/pages/interviews/CandidateDetailsDialog.tsx:36` builds the editor inside `ConfirmDialog`. `StageMoveDialog.tsx:49` does the same for non-destructive moves (Start screening, Mark hired), while Mark withdrawn confirms inline.
- Fix: edit the details in place on the profile, and use the inline confirm for stage moves. Size M. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### CA-13: A malformed JSON body answers 500
- Severity: minor
- Kind: broken
- Where: `POST /api/interviews/applications/:id/move`
- Evidence: OBSERVED twice. Body `{"move":"hire","basedOn":oops}` answered `{"error":"Internal server error"}` with status 500.
- Why: not traced; probably the shared body-parser error path, so likely app-wide.
- Fix: answer 400 with a sentence. Size S. Repo: middleware
- Ledger: new

#### CA-14: The overdue reminder's "once" does not survive a restart
- Severity: minor
- Kind: broken
- Where: `middleware/src/lib/interviews/overdue-sweep.ts:19`
- Evidence: READ. The rung keys are a module-level set, so a restart re-rings every owed seat and two instances ring twice.
- Why: no stored marker.
- Fix: store the mark with the interview or the notification. Size S. Repo: middleware
- Ledger: new (C-4 records the same weakness for the waiting-room bell only)
- Fixed: 1 December, `76cf44f23`. A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.

#### CA-15: Normal states log console errors
- Severity: minor
- Kind: broken
- Where: candidate profile, Prepare, room (lead and guest)
- Evidence: OBSERVED.
  - `GET /api/interviews/candidates/:id/resume 404` on every candidate with no résumé.
  - `GET …/runs 404` and `…/runs/events 404` in the room before the round is live, and the same on `/api/interview-invite/runs` for the candidate.
- Why: the pages ask before the state allows, and the routes answer not-found for "none yet".
- Fix: answer 200 with an empty result, or do not ask until live. Size S. Repo: middleware, portal
- Ledger: new

#### CA-16: Upcoming scrolls sideways at 900px, and the time field shows a raw zone id
- Severity: minor
- Kind: consistency
- Where: `/interviews/upcoming`, recruiter
- Evidence: OBSERVED. The walk's own facts give 968px content in a 900px viewport, with the Actions column off screen (`G3b-upcoming-900.png`). "Set the time…" puts the field above the table, away from its row, with the hint "Shown in America/New_York" (`loop5-set-time.png`).
- Why: the hint is `portal/src/pages/interviews/UpcomingPage.tsx:279`.
- Fix: let the row wrap as it does at 390, and name the zone in words. Size S. Repo: portal
- Ledger: new (C-17 covers the wrapped saved line only)

#### CA-17: Tenant Settings is a read-only list of environment variables
- Severity: minor
- Kind: missing
- Where: `/interviews/settings`, recruiter
- Evidence: OBSERVED. 14 rows, each showing a name such as `INTERVIEWS_MEDIA_RETENTION_DAYS`, with copy like "The tenant is on: every interviews route answers." Nothing can be changed.
  - Its breadcrumb is "Hire › Openings › Settings".
  - The rail's own "Settings" goes to `/settings`, a different page.
- Why: `middleware/src/routes/interviews/settings.ts` has a GET only.
- Fix: plain names, say who can change each value, and one name per settings page. Size M. Repo: portal, middleware
- Ledger: new

#### CA-18: The role-gate page speaks in role ids
- Severity: polish
- Kind: content
- Where: any gated route, for example `/interviews/upcoming` as an interviewer
- Evidence: OBSERVED. "Upcoming opens for recruiter; you are signed in as interviewer. Ask a recruiter for recruiter." Also "needs hiring-manager or recruiter".
- Why: not traced; the gate prints the role ids.
- Fix: use role labels and drop the "ask for" sentence where it makes no sense. Size S. Repo: portal
- Ledger: new

#### CA-19: Seed details that contradict each other
- Severity: polish
- Kind: content
- Where: Wen's bell; Candidates list
- Evidence: OBSERVED. "Your scorecard is due: Leadership" is dated "3d ago" for a round that ended yesterday. The Applied column mixes "28 Oct 2026" with "6d ago".
- Why: seed stamps in `middleware/src/mock/interviews.ts`; the date format switches by age.
- Fix: align the bell's date with the round. Size S. Repo: middleware
- Ledger: new

#### CA-20: A not-found opening shows its id in the breadcrumb
- Severity: polish
- Kind: content
- Where: `/interviews/openings/op-ios` as the hiring manager of other openings
- Evidence: OBSERVED. Breadcrumb "Hire › Openings › op-ios".
- Why: the trail falls back to the path segment.
- Fix: show "Not found". Size S. Repo: portal
- Ledger: new

#### CA-21: Tab rows are cut at phone width
- Severity: polish
- Kind: consistency
- Where: My interviews and My openings, 390×844
- Evidence: OBSERVED. "Scorecards due" and "Done" sit off screen (the Done tab's right edge is at x=600); My openings' stage tabs run to x=895 (`n-int-desk.png`, `n-hm-openings.png`). I did not test whether the row scrolls.
- Why: the tab row does not wrap.
- Fix: scroll hint or a wrap. Size S. Repo: ui-components
- Ledger: new

### Already known
- C-1: cancel, "did not take place", withdraw all pass in walk G1; withdrawing with a live link cancelled the round and the link answered "This link no longer works."
- C-2: the four stage moves and the no-hiring-manager warning pass in G1d and G1e.
- C-3: the simulated-runner label shows for both seats.
- C-4: the waiting bell reaches lead and panel (G1g); the lead's Admit worked in my loop. A panel member's admit was not walked.
- C-5: notes and same-browser drafts pass (G2a, G2b); CA-1 is the new part.
- C-6: details edit, invitation message and "I can't make this time" all work; the recruiter's row showed the note and a bell rang.
- C-9: "Milo recommends" renders nothing with the setting off (G3d).
- C-17: conflict warning and Missed label pass (G3a, G3b).
- C-18: `notes` is still sent to the recruiter and hiring manager and shown nowhere; a new kit still starts empty.
- CI-13: not re-run.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Every `/interviews` route | recruiter, both interviewers, hiring manager | walked, 1440 | 47 route and role pairs, facts in `sweep1.json` |
| Create opening, fill kit | recruiter | walked | through the forms, saved and reloaded |
| Add candidate, assign, set time, make link | recruiter | walked | through the pages |
| Accept, prepare | lead, panel | walked | lead accepted; panel member's row seen |
| Candidate door | guest | walked, 1440 and 390 | landing, consents, device check, waiting, admitted, re-open, can't make it, dead link |
| Room | lead | walked without a call | every tab read |
| Scorecard | lead | walked to the recap step | submitted by API |
| Debrief, decision, hire | hiring manager, recruiter | page read, writes by API | |
| Reschedule twice, withdraw, stale edit | recruiter | API | |
| Contact details by role | all four | API | interviewer gets no email; unassigned interviewer and other-opening manager get 404 |
| Personal-data deletion | recruiter | API | name, email, reasons removed at once; periods 90 days, 4 years, 30 days |
| Phone width | all three plus guest | walked | 12 pages |
| Page sources | — | read | no inline styles or raw HTML in the tenant's pages |
| Walks G1, G2, G3 | — | re-run | 22 pass, 1 fail |

### Not covered
- Live video, the call footer and End interview: no media stack here.
- The live assistant: coach, plan, recap and private answers on a real model. The pages show "Milo could not write a recap for this interview" without it.
- "Milo recommends" with its setting on, and candidate captions with theirs on: both need a restart with a flag.
- The overdue bell on a fresh process: needs a restart, so CA-14 is read only.
- A panel member admitting while the lead is absent: needs live presence.
- Whiteboard round, pad Run, record playback, résumé upload, pausing or closing an opening, two people saving a kit at once.
- Exporting a candidate's data: I saw only a per-interview Milo export route and did not test it.
- Scorecard free text after a personal-data deletion: the candidate I deleted had no rounds.
- Why "Recordings 1" shows on a candidate whose round had no call: seen, not traced.
- Why Accept logged one `POST …/answer 409` before succeeding: seen once, not traced.

## Candidates, second pass

### Summary
The surfaces of a round work on the mock: the pad syncs between lead, panel and candidate, the whiteboard opens for both sides, notes save, and the record plays back code and board. The gaps are in what those surfaces say afterwards and around them. The record presents simulated runs as real passes and failures. A personal-data deletion reports itself complete while the name and email stay in scorecard text. Closing an opening is a label: its candidates, rounds and links carry on, and no list shows the state. Résumé rules, the two deletion scopes and the retention periods (90 days for media, 4 years for scorecards and consents, 30 days to finish a deletion) behave as designed.

### Top gaps
1. CA-22 The record page shows simulated runs as real results.
2. CA-23 "Delete personal data" leaves the name and email in scorecard text and reports nothing left.
3. CA-24 Closing an opening changes nothing for its candidates and rounds, and no list shows it.
4. CA-25 A panel member is belled to let the candidate in but has no way to.
5. CA-26 The room does not notice the round ended; an ended round's room is a dead page.
6. CA-27 An interviewer taken off a round after accepting is not told.
7. CA-28 A candidate's data cannot be exported.
8. CA-30 The second person to save a kit must retype everything.
9. CA-32 With its setting on, "Milo recommends" says the same "Inconclusive" on both seeded rounds opened.
10. CA-31 On the simulated runner every program finishes with exit code 0.

### Findings

#### CA-22: The record page shows simulated runs as real results
- Severity: major
- Kind: trust
- Where: `/interviews/rounds/:id/record`; recruiter, hiring manager, lead, panel; 1440
- Evidence: OBSERVED on one round, as all four roles.
  - In the live room the candidate ran `while True: pass`; both seats read "Simulated runner: Run shows example output, it does not execute this code."
  - After the end, the record showed "Finished · Run by Candidate · Python 3.12.7 · 300 ms · 18 MB · Exit code 0 · The run finished."
  - The timeline markers are labelled "Run 1 failed, by Kwame" and "Run 3 passed, by Hugo Marchetti".
  - The word "simulated" appears nowhere on the page. Screenshot `rec1-record-live-round.png`.
- Why: `portal/src/pages/interviews/InterviewRecordPage.tsx:174` draws the run output without the runner line that the pad draws (`portal/src/pages/interviews/pad/PadRunControl.tsx:17-21`). Each run's result carries `backend: "mock"`, so the page can tell. `mock` is also the default runner.
- Fix: show the runner line on the record for any mock run, and say "simulated" in the marker label instead of passed or failed. Size S. Repo: portal
- Ledger: new (C-3 covers the room only)
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CA-23: "Delete personal data" leaves the name and email in scorecard text and reports nothing left
- Severity: major
- Kind: trust
- Where: candidate profile, Activity tab, "Delete personal data…"; then `/interviews/candidates/:id/debrief`
- Evidence: OBSERVED twice by API, in two mock worlds.
  - The lead submitted a scorecard whose summary and note named the candidate and gave their email address.
  - The recruiter ran the deletion with scope `personal`. The profile became "Name removed".
  - The hiring manager's debrief still returned both texts with the full name and the address.
  - The deletion row listed contact details, the résumé and private notes as removed, and `left: []`, so the "Not removed" column is empty.
  - The prompt says "Their scorecards and the record of their consent answers stay for four years after each interview, without the contact details." (`file1-delete-personal-prompt.png`).
  - On another candidate the transcript lines ("Hi Ingrid…") and the run ids kept the first name until the second button, "Delete recordings and transcripts…", was pressed. The prompt does not mention that either.
- Why: not traced to a line. The personal scope removes the kinds its row lists; nothing rewrites submitted scorecard text.
- Fix: replace the candidate's name and email in scorecard text at deletion, or list "scorecard text" and "recordings and transcripts" under Not removed in the log and the prompt. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CA-24: Closing or pausing an opening changes nothing for its candidates and rounds, and no list shows it
- Severity: major
- Kind: missing
- Where: `/interviews/openings/:id/edit` Details tab, then Openings, Candidates, Upcoming, the profile and My interviews; recruiter and interviewer
- Evidence: OBSERVED by API and through the pages on iOS Engineer.
  - After Closed, its five candidates stayed Applied, Screening and Interviewing, and its two scheduled rounds stayed.
  - A new invite link was made (201), the candidate's link opened, and an interviewer accepted a round on it.
  - Only adding a candidate and assigning a round are refused (409, "This opening is not open…").
  - The confirmation read "Save the kit … Details edited … Interviews already arranged keep the questions chosen for them." The answer was "Saved. Everyone who reads this opening sees the new kit now."
  - The Openings table has no state column or chip, only a State filter. The Candidates list, Upcoming, the profile and My interviews say nothing.
  - "Assign a round" is still offered and its form opens with no mention of the state.
  - Right after the save, the editor's rail still listed the opening under "Open 3" (not re-checked on a fresh load).
  - Screenshots `op-save-confirm.png`, `op-closed-openings-list.png`, `op-closed-assign.png`.
- Why: the state is enforced in two places only, `middleware/src/routes/interviews/candidates.ts:136` and `middleware/src/lib/interviews/assign.ts:112`. The list filters on it and never draws it (`portal/src/pages/interviews/OpeningsPage.tsx:54-78`).
- Fix: on close, say how many candidates and rounds are affected and ask what happens to them; bell the seats and the hiring manager; show the state in the Openings table, the profile and Upcoming; hide Assign. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CA-25: A panel member is belled to let the candidate in but has no way to
- Severity: minor
- Kind: missing
- Where: `/interviews/rounds/:id/room`, panel seat, lead absent
- Evidence: OBSERVED on two rounds.
  - The candidate knocked. Lead and panel both got "The candidate is waiting … Open the room to let them in." The candidate read "The interviewer has been told you are here."
  - The panel member's room showed only the chip "Waiting for the lead to let them in": no control and no reason (`r2-wen-room-waiting.png`).
  - `GET …/waiting` answered `mayAdmit: false`. `POST …/admit` answered 403 "Join the call first. A panel member can let the candidate in from the call while the lead is not in it."
  - On the plain mock "Join the call" is disabled (CA-3), so a panel member can never admit.
- Why: the rule needs the member in the call (`middleware/src/lib/interviews/waiting-room.ts:57-62`). The page draws the chip and nothing else (`portal/src/pages/interviews/InterviewRoomPage.tsx:335`).
- Fix: tell the panel seat "Join the call to let them in", word its bell to match, and let the panel admit from the room in the mock world. Size S. Repo: portal, middleware
- Ledger: already row C-4 (the rule was built and not looked at in a browser; this is the look)

#### CA-26: The room does not notice the round ended, and an ended round's room is a dead page
- Severity: minor
- Kind: broken
- Where: `/interviews/rounds/:id/room`, lead and panel
- Evidence: OBSERVED.
  - The round was ended from another session. Three seconds later the lead's open room still showed "Let in", "Did not take place" and "Join the call" (`r4-room-ended.png`).
  - A fresh load of the ended room shows the tabs, a pad toolbar with Run, "This code pad is not open to you.", "Nothing has been run yet." and one button, "Open My interviews".
  - It has no link to the scorecard now due or to the record.
  - The panel member's chip also read "Waiting for the lead to let them in" 2.5 seconds after the lead admitted; it was right on a fresh open. I did not wait longer.
- Why: not traced. The room appears to read state on load and on its own actions.
- Fix: re-read on the round's state changes, and replace the ended room with "This interview has ended", "Write your scorecard" and "Open the record". Size S. Repo: portal
- Ledger: new

#### CA-27: An interviewer taken off a round after accepting is not told
- Severity: minor
- Kind: missing
- Where: `PUT /api/interviews/interviews/:id/panel`; My interviews, the bell
- Evidence: OBSERVED.
  - The lead had accepted; the recruiter put the other interviewer in his place.
  - The round went back to "To accept" and the new lead got "You are now on: …".
  - The old lead lost the round from My interviews, his Prepare link read "Round not found. There is no round here that you can open.", and his bell had no entry.
  - Swapping him back asked him to accept again.
- Why: `middleware/src/routes/interviews/assignments.ts:218` notifies the newly seated only.
- Fix: a bell to each removed seat, and a "you were taken off this round" page for their old links. Size S. Repo: middleware, portal
- Ledger: new

#### CA-28: A candidate's data cannot be exported
- Severity: minor
- Kind: missing
- Where: candidate profile, every tab, every role; the API
- Evidence: OBSERVED.
  - The profile has no export, download or print control.
  - The only export is "Export what Milo showed for <round>", one per round.
  - The interviews API has no candidate export route.
  - The candidate's notice explains how to ask for deletion only.
- Why: not built.
- Fix: a recruiter "Export this candidate's file" with details, stage history, consents, scorecards, transcripts and the deletion log. Size M. Repo: middleware, portal
- Ledger: new

#### CA-29: After a personal-data deletion the application stays open in the pipeline
- Severity: minor
- Kind: missing
- Where: Candidates list, debrief
- Evidence: OBSERVED.
  - "Name removed" stayed in Debrief, and the hiring manager's advance, hold and reject were all allowed.
  - Editing the details was refused: "This candidate's details were deleted, so they cannot be edited."
  - Nothing asked the recruiter to close the application.
- Why: the deletion does not touch the stage.
- Fix: offer "and mark withdrawn" in the deletion prompt when an application is open. Size S. Repo: middleware, portal
- Ledger: new

#### CA-30: The second person to save a kit must retype everything
- Severity: minor
- Kind: missing
- Where: `/interviews/openings/:id/edit`, two recruiter sessions
- Evidence: OBSERVED.
  - A saved a round name. B's save answered 409: "Someone else saved this opening while you were editing. Your changes are still on the page: reload to see theirs, then make yours again."
  - Nothing was overwritten.
  - The page offers no reload, compare or keep-mine control, and every further Save repeats the message.
  - A reload dropped B's two edits (`kit-conflict-B.png`).
- Why: one revision guards the whole kit (`middleware/src/routes/interviews/openings.ts:46,70`).
- Fix: "Load their version and keep my edits" when the edits touch different rows, or at least show what changed. Size M. Repo: portal
- Ledger: new

#### CA-31: On the simulated runner every program finishes with exit code 0
- Severity: minor
- Kind: mock-only
- Where: the pad in the room, all three seats
- Evidence: OBSERVED.
  - A syntax error, `raise ValueError`, `1/0` and `while True: pass` each returned "Finished · Python 3.12.7 · 300 ms · 18 MB · Exit code 0 · The run finished."
  - Anything but a literal print returns "[demo workspace] print(x) is not simulated here: this runner prints literal values only."
  - Only a `mock:timeout` comment gave "Timed out … 10.00 s", with a working Cancel.
  - The line "Simulated runner: Run shows example output, it does not execute this code." shows for lead, panel and candidate.
  - Two people pressing Run at once both ran.
  - Each simulated run books $0.0017 against the opening's cap.
- Why: the mock plays a script from the text and never executes (`middleware/src/lib/interviews/runs/mock-executor.ts:1-27`).
- Fix: on the mock, replace the status, version, time, memory and exit code with "Not run (simulated)", and use one name instead of "Simulated runner" and "demo workspace". Size S. Repo: middleware, portal
- Ledger: already row C-3 for the label; the invented result row is new

#### CA-32: With its setting on, "Milo recommends" says the same "Inconclusive" on both seeded rounds opened
- Severity: minor
- Kind: content
- Where: `/interviews/rounds/:id/scorecard` with `INTERVIEWS_MILO_RECOMMENDATION=on`
- Evidence: OBSERVED.
  - It shows on a round's scorecard page for the lead after submitting, the opening's hiring manager and the recruiter. An interviewer off the round and another opening's manager get not-found. It is hidden while rating.
  - It is not on the debrief, where the decision is made.
  - It is marked as advice: "Milo recommends · Inconclusive · … From the panel's ratings and the transcript evidence; the panel decides."
  - Two seeded rounds both read "Inconclusive. No evidence in the transcript for Communication." One sits above a lead card "Go, strong yes" with Communication 4 of 4 (`mr-amara-ingrid-coding.png`).
  - The hiring manager's page lists all three of the candidate's scorecards under the one block, which is computed from the round in the address only.
  - "The panel decides", but the stage decision is the hiring manager's.
  - A round run on the mock has no recap, so no block.
- Why: `portal/src/pages/interviews/ScorecardPage.tsx:132-140` uses this round's cards and recap and draws the block at the top of the page. The seeded recaps carry no Communication evidence (seed not traced).
- Fix: when C-9 moves it to the server, draw one block per round beside that round's card, say the hiring manager decides, and seed Communication evidence. Size S. Repo: portal, middleware
- Ledger: already row C-9 for "not on the debrief, not stored"; the rest is new

#### CA-33: "Recordings 1" counts rounds, not recordings
- Severity: minor
- Kind: content
- Where: candidate profile, Recordings tab
- Evidence: OBSERVED. A round with no call gave "Recordings 1 / 1 recording"; its link opened a record that says "There is no recording of this interview." (`rec1-profile-recordings.png`).
- Why: `portal/src/pages/interviews/CandidateProfilePage.tsx:376-380` lists every round whose state has a record (`portal/src/lib/interviewsRecord.ts:45`), whether or not media exists.
- Fix: name the tab "Records", or count only rounds with a recording. Size S. Repo: portal
- Ledger: new (the loose end from the first pass, traced)

#### CA-34: The résumé is PDF only, cannot be downloaded, and its hint prints the accept string
- Severity: minor
- Kind: missing
- Where: candidate profile, Résumé tab, recruiter
- Evidence: OBSERVED.
  - `.docx` and `.txt` are refused: "resume.docx" has an unsupported file type.
  - The hint under the drop zone reads "application/pdf,.pdf · Up to 10.0 MB".
  - The viewer has no download link.
  - At 1440×900 the Replace drop zone fills the fold and the document sits below it (`file1-resume-replaced.png`).
- Why: `middleware/src/lib/interviews/resume/rules.ts:22-24`. The hint is the library's upload control echoing `accept`.
- Fix: take `.docx`, write the hint in words, add a download link, and make Replace a compact control. Size S. Repo: portal, ui-components, middleware
- Ledger: new

#### CA-35: The opening editor's "Close" closes the editor
- Severity: polish
- Kind: content
- Where: `/interviews/openings/:id/edit` header
- Evidence: OBSERVED. "Close", "Discard…" and "Save…" sit together on a record whose State field has a "Closed" value (`op-closed-view.png`).
- Why: not traced.
- Fix: "Done" or "Back to the opening". Size S. Repo: portal
- Ledger: new

#### CA-36: Presence avatars on the whiteboard read "Y(" and "C("
- Severity: polish
- Kind: content
- Where: record of a whiteboard round; the candidate's live board
- Evidence: OBSERVED. The record's canvas carries an avatar "Y(" with a count (`rec1-iv-b8w3q6ld.png`). The candidate's own avatar on the live board reads "C(".
- Why: not traced; probably initials taken from a label that contains a bracket.
- Fix: take initials from the name, and show no presence bubble on a record. Size S. Repo: portal or ui-components
- Ledger: new

#### CA-37: Seed and label drift around runs and the knock
- Severity: polish
- Kind: content
- Where: live room, record, My interviews
- Evidence: OBSERVED.
  - The seeded live round's last run shows "[True, True, True, False, False] / ok" for pad code that prints nothing; Run on the same code gives "The program printed nothing."
  - Seeded runs read "Run by Kwame"; a real candidate's run reads "Run by Candidate".
  - The candidate sees "Run by Interviewer" although the waiting room named the lead.
  - The seeded lead has accepted rounds but has not acknowledged the panel notice the product demands before accepting.
  - The knock card's accessible name is "New question: Kwame Asante is waiting".
- Why: seed in `middleware/src/mock/` (not traced to a line); the knock card reuses the question card.
- Fix: align the seed, and give the card its own name. Size S. Repo: middleware, portal
- Ledger: new

### Re-checked
Only Chromium is installed here, so "two browsers" means two separate Chromium processes with fresh profiles (build 148). Neither re-check has been tried in a second engine.

- **CA-1: confirmed.** As the same interviewer:
  - Browser A rated 3 and typed a note. The server draft was revision 5 with the rating and the note.
  - Browser B opened the same scorecard. Its form was empty and it read "Your draft is saved for you alone until you submit."
  - The server draft was then revision 7 with `ratings {}` and `notes {}`.
  - Opening the page once in a fresh browser, before any typing, had already written an empty draft.
- **CA-6: confirmed, and the waiting room has the same cut.** At 390×844:
  - Landing: "When" is 104px wide with 251px of text, on one line with an ellipsis ("Tuesday, Dec…"). "Role" is cut the same way ("Engineering M…").
  - Waiting room: "When" has the same 104 against 251.
  - The step row is 294px wide with 487px of content on every step, so "Camera and microphone" and "Waiting" are off screen.
  - The device-check heading is cut too: "Check your camera and m…".
  - Screenshots `ca6-shell-first.png`, `ca6-shell-waiting.png`, `ca6-full-first.png`.
- **Loose end, `POST …/answer 409` before Accept: by design.** The first Accept from someone who has not acknowledged the current panel notice answers 409 with the notice attached. The page shows it, records the acknowledgement and sends Accept again. The only defect is a red console error in a normal flow, the same family as CA-15.
- **Loose end, "Recordings 1": traced; see CA-33.**

### Already known
- C-3: the simulated-runner line shows for lead, panel and candidate at 1440 and for the candidate at 390.
- C-4: the knock bell reaches lead and panel. A panel member's admit needs them in the call, which the plain mock cannot do (CA-25).
- C-5: room notes save, survive a reload, lock once the scorecard is in, and are removed by a personal-data deletion.
- C-9: "Milo recommends" is absent from the debrief and from any export with the setting on.
- C-11 and C-27: with captions on, the candidate's room shows a "Captions" switch, on by default, reading "Captions start when the transcript starts in the call." The read answers `running: false`, with no errors. The notice still tells candidates they are not shown the transcript.
- C-18: the candidate `notes` field is still stored, shown nowhere, and cleared by a deletion.
- C-23: the whiteboard round is still not walked end to end; this pass opened the board for both seats and read a seeded record only.
- CA-3: "Have Milo ask" answers "Milo is not in this call. Invite Milo from the call bar, then try again." The Chat tab waits for a call. The candidate's Join button still carries the environment-variable title.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Coding round's room: pad, Run, tabs | lead, panel, candidate | walked, 1440 | six run cases, two seats running at once, every tab, notes saved and reloaded, Insert a question |
| Candidate's room | guest | walked, 1440 and 390 | pad, runner line, captions switch |
| Whiteboard round's room | lead, guest | opened only | made live by API; board in sync on both sides; nothing drawn |
| Record page and playback | recruiter, hiring manager, lead, panel | walked | a round just ended, two seeded scored rounds, every code marker, board checkpoints listed |
| "Milo recommends" with the setting on | lead, panel, hiring manager, recruiter | walked | scorecard page and debrief |
| Candidate captions with the setting on | guest | walked without a call | 1440 and 390 |
| Opening pause, close, reopen | recruiter, interviewer | walked and API | every list checked afterwards |
| Two sessions saving one kit | recruiter twice | walked | |
| Résumé | recruiter by page; all four by API | walked | types, size, empty file, who reads, response headers, replace, remove |
| Deleting a candidate with rounds and scorecards | recruiter, hiring manager | page for the prompts, API for the effects | both scopes |
| Retention periods | none | API | 90 days, 4 years, 30 days; an hourly sweep is started in `middleware/src/index.ts:414` |
| Retention sweep | none | mock control | one pass at clock +100 days removed the recording, transcript, pad log and runs of three rounds |
| Panel member with the lead absent | panel, lead, guest | walked | two rounds |
| Interviewer swapped after accepting | recruiter, both interviewers | API and pages | |
| CA-1 and CA-6 | interviewer, guest | walked, fresh sessions | two browser processes |

### Not covered
- Live video, the call footer, End from the call and the call's chat: no media stack. Without it both seats' Join is disabled and the round was started and ended by API.
- The live assistant: coach, recap, Milo asking a question, captions with real lines, and "Milo recommends" on a round actually run.
- Drawing on the whiteboard, checkpoints and reveal in a live round, and the provided-design tab.
- The pad's language switch (a custom select I did not drive), and what happens when runs reach the interview's spending cap.
- The consent step's wording with captions on: the seeded consents skipped the step.
- The retention sweep on its own hourly timer; one pass was run through the mock control instead.
- The résumé as the hiring manager and interviewer see it in the page (API only).
- Phone width for the lead's room, the record page and the opening editor.
- The Postgres store.
