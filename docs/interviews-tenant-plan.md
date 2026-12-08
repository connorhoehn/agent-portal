# Plan: the `interviews` tenant

Status: built end to end in the mock world (27 November 2026); the tenant's pages, middleware routes, the candidate's invite flow and Milo in the interview call all exist. Open work is tracked in `docs/ledger.md` under the Candidates rows (C-1 to C-27), not here. This document stays as the design and decision record: it was written as a plan on 16 November 2026 and audited the same day, and the sections below keep the wording of the time, so some "not built" and "open" lines in them are history.

## What this is

A sixth tenant, shown as "Interviews", for running job interviews end to end.

1. A recruiter creates an opening, adds a candidate and assigns an interview round to an interviewer.
2. The interviewer accepts, prepares from the candidate's résumé and the opening's question kit, and conducts the interview in a call.
3. The candidate, who has no account, joins through a candidate portal from an invite link.
4. Milo is in the call. It transcribes, suggests follow-up questions to the interviewer in the footer prompt, and asks one aloud only when the interviewer approves it.
5. A technical round has a shared code pad that both people type in, with a Run button backed by an execution queue (mocked first).
6. Afterwards the interviewer fills a scorecard, reviews Milo's evidence recap, and submits a personal go or no-go.
7. The recruiter and the hiring manager see the submissions, the recording and each round's result, and the hiring manager decides the candidate's next stage.

Two interview types share the same flow: technical (the focus) and behavioural (no code pad).

## What exists and what does not

Read from the code on 16 November 2026.

| Need | Today |
|---|---|
| A tenant | Declared in `tenants/manifest.json`; `scripts/gen-tenants.mjs` generates most of the registration. The newest tenant, `access`, is the template (about 80 files). |
| Calls, pre-join, ringing | Built. Lobbies are named `<tenant>:<family>:<id>`; every seat needs a signed-in session with a grant in the tenant. |
| Someone without an account in a call | Does not exist. No guest link, invite token or public page. |
| Recording and playback with a synced transcript | Built (the media stack decides whether a call records; `RecordingPlayer` with `TranscriptPanel`). Readable by every participant. |
| Milo | Built, but tied to the `orgiq` tenant and to initiative lobbies: who may invite, who may read the record, who pays and which tools it may call all assume employees. |
| Milo raising something for a person to confirm | Built (proposals, the decision watcher on Bedrock, the footer prompt deck). |
| Milo saying a sentence the server chose | In chat: built. Aloud: not possible today; the live session takes no text and the voice gate has no reason for it. |
| A collaborative code editor | Does not exist. `CodeEditor` in the library is a textarea. The collaboration stack under the documents feature (Yjs over the gateway, awareness, snapshots) is built and can carry one. |
| Paste detection, edit playback | Do not exist. |
| Running code | `POST /api/capabilities/code-interpreter/execute` runs Python on AgentCore Code Interpreter, synchronously, with no queue and no streaming. Nothing runs Swift. The mock counts `print(` calls. |
| Live job output to the browser | Built (server-sent events, `lib/sse.ts`). |
| Scorecards | Pieces exist: the assessment tenant's rubric levels and evidence shapes, the library's `VerdictPanel`, `SignoffPanel`, `CompareDeltaTable`. No rating input. |
| Tables, detail pages, drawers, stage trackers | Built (`CollectionPage`, `DetailPage`, `DataTable`, `WorkflowStepper`). |
| Résumé upload | Upload links accept PDFs. There is no PDF viewer. |
| Scheduling | Does not exist: no date picker, no calendar, no "upcoming" list. |
| Assign and accept | The bell and "My work" exist; the access tenant's request and approve flow is the closest pattern. |
| Shared editing in the mock world | Not available. Shared documents ride a separate socket to the real gateway, which only the social profile runs; the plain mock world, where the journeys walk, has none. |
| Recordings in the mock world | Not available. Recordings come from the media stack. |
| Packages | None of what the new pieces need is installed: an editor (CodeMirror with its Yjs binding), a PDF renderer, a speech client. Installs are not done in unattended runs here, so each is a step the owner runs or allows. |

## Decisions

Each is made here so the work can start. The ones marked "owner" are the ones most worth overruling; the default stands until then.

1. **Tenant.** Id `interviews`, label "Interviews", API under `/api/interviews`, portal under `/interviews`, one server flag `INTERVIEWS_ENABLED`, off by default.
2. **Roles.** Role ids are global, and `hr-admin` belongs to Work, so: `recruiter` (owns openings, candidates, assignment and scheduling; sees everything in the tenant), `interviewer` (sees only the interviews assigned to them), `hiring-manager` (sees their own openings: candidates, rounds, recordings, results; decides the stage). The cross-tenant `admin` passes as elsewhere.
3. **The candidate is not a user.** An interview has an invite link carrying a signed token for that one interview, which expires. It mints a guest identity with no grants in any tenant. A guest can reach exactly five things: the candidate portal pages for that interview, the interview's call, its call chat, its code pad, and its runs (starting one and reading its output). Everything else is refused by default, and the tests start from a guest and try the rest. The token is exchanged for a session cookie on first load and removed from the address, and the interviewer admits the guest from a waiting room. The product does not verify who the candidate is.
4. **Two sides of one record.** The panel side is the recruiter, the assigned interviewers and the opening's hiring manager. The candidate side is the candidate. The transcript, Milo's suggestions, notes, scorecards, the recap and the recording are panel-side only. This replaces the meeting assistant's rule that everyone who held a seat reads the record, for this tenant only.
5. **Consent comes first and is separate.** Before the candidate can join, the portal shows a versioned notice and asks three things separately: recording, transcription, and Milo's assistance. Milo's assistance needs transcription, so declining transcription declines both; the portal says so. Each answer is stored with its time and the notice version. Declining is allowed: the interview runs without that part (no Milo, or no recording), the interviewer is told only what is off, the recruiter is told so they can arrange what replaces it, and the choice appears nowhere on a scorecard or a debrief. Nothing of the candidate is recorded or transcribed before consent. Panel members are recorded too and see the same notice once, when they accept an assignment.
6. **Milo is a listener and an adviser. It never scores.** Milo gathers evidence with a source on every claim (a transcript moment, a code snapshot, a run result). It never rates, ranks or recommends go or no-go (the scorecard's recommendation pill is a fixed rule over the people's ratings, see "Milo's recommendation on the scorecard"), and it never infers anything from a face, a voice or a tone: transcript and code only. The person decides, and the record shows it.

   How the guard holds this (`middleware/src/lib/interviews/judgement.ts`, no model, deterministic, erring on refusing). Three layers. First, the text is normalised: case, quotes, contractions, and every name for the candidate (she, him, their, the applicant) folded to one token, so one rule reads every pronoun. Second, judgement rules run on it: hiring and advancing, rating, ranking, grading, recommending, fit and the bar, comparisons and superlatives (better than, best, weakest, the most convincing), verdicts on an answer (thin, impressive, red flags, concerns about her) and the manner (shaky, hesitated, seemed nervous); the lead's free-form question gets wider rules than Milo's own words, because a fair search never needs "weakest" but a fair question to the candidate may say "struggle". Third, language: the rules read English and a round runs in English, so a question that does not read as English (another script, a function word or accented word of another language) is refused with the fixed answer rather than translated, and Milo's words that do not are dropped. The same detector checks Milo's output before it is shown (the coach's suggestion, the private answer, the plan's reasons, the recap, and the notes' list of taken suggestions), as the backstop for a paraphrase the question check missed. A table of allowed and refused asks and outputs (`__tests__/judgement.table.test.ts`) is the bar; a judgement in English words none of the rules name can still pass, and the person decides.
7. **Two engines behind one Milo.** The live session stays what it is today, the listener that produces the attributed transcript. A second, text-only "coach" on Bedrock (Amazon Nova) reads the transcript, the opening's kit, the résumé and the current pad, and produces suggestions, private answers to the interviewer and the recap. New model work is AWS-native; the coach has a scripted stand-in in the mock world, chosen the way `session-select.ts` chooses. The cost of this choice: the live session is a speech-to-speech model, about $3 an hour by the meeting assistant's own design figures, used here only to listen. That is accepted for the first version because the attributed transcript already works on it; row I3.9 prices an interview end to end and designs a listener on Amazon Transcribe behind the same session interface, which would be cheaper and AWS-native. (owner)
8. **Suggestions go to the interviewer only, in the footer prompt.** One at a time, tied to a competency from the kit, at most one every 90 seconds, never while one is waiting. Three answers: "I'll ask it" (marked as used), "Have Milo ask" (decision 9), "Skip". Every suggestion, whether it was shown, and the answer are written to an append-only log with the model id and prompt version.
9. **Milo speaks the way it already does in the app (owner, 17 November).** The spoken experience in an interview is the same one the Work footer's voice navigator and Milo in group meeting calls already give: the same OpenAI live session, the same voice relay and voice gate, and the same footer controls (`SocialFooter`, Milo's bar controls, the prompt deck). No second voice provider and no new install. What is interview-specific is only what may be said: nothing the live model says on its own is relayed to the candidate; Milo says aloud only text the server already holds (a question the lead approved, or a repeat of it), sent to that session to say verbatim under the voice gate's `approved` reason, and posted in the call chat and logged first. Rows I3.5 and I3.8 build on the meeting assistant's call path, not beside it. *Amended 18 November (owner):* Milo may also run its interview tools (see "Milo's interview tools"): the live session hands a request to its background agent, the agent's function call runs on the server, and what Milo then says is still a line the server holds. Nothing the live model says on its own is relayed, and what a model writes reaches the candidate only as pad text the server checked. *Amended 7 December (the rebuild plan, `milo-rebuild/REBUILD-PLAN.md` §6 item 2):* the same voice relay and the same footer bar, but not the same live session. Milo's interview lines are text-to-speech of exactly the logged line (`meeting-assistant/turn/speak.ts`), chosen by a text model on the turn owner, which is the default for interviews (`MILO_TURN_OWNER=0` opts out). The voice may not match the live session's exactly. The live session is still opened for interviews and unused until the phase-1 deletions (ledger M-3).
10. **What the candidate may ask Milo.** Two fixed requests, each answered with text the server holds, never by a model: "Milo, repeat the question" (the last approved question again) and "Milo, how much time is left" (from the clock). Anything else from the candidate gets one fixed sentence saying what Milo can do for them. Nothing about the problem, no internal data, no tools. (owner: or nothing at all.) *Amended 18 November (owner):* the candidate's requests are the tools registry's. The two fixed requests stay instant (exact phrases, no model). While the lead's per-interview switch "Candidate can ask Milo" is on (off by default), the candidate may also ask for test cases, an import or a helper in the pad. Milo never writes the question's answer, and never data or judgement. The lead may always ask, and a request the lead makes on the candidate's behalf is the lead's.
11. **The code pad.** A new library component, a CodeMirror 6 editor bound to a shared text over the existing Yjs gateway provider, with remote carets and language modes (Python, Swift, JavaScript, TypeScript, Java, Go, C++). The interviewer can insert a question's prompt and starter code from the kit, and "Have Milo ask" on a coding question does the same insert as Milo asks it. Library first, then the portal. The editor and its Yjs binding are new packages (see "What exists").
12. **Pastes and edits are events, not accusations.** The pad records each paste (who, when, how many characters) and keeps a timed log of edits per person. The record page plays the code back beside the recording and shows pastes as plain markers. The product does not claim to detect outside help.
13. **One run interface, a mock behind it first.** Run requests go to a queue and their output streams back to both people. The mock executor returns scripted, realistic results. Real backends come later behind the same interface: AgentCore Code Interpreter for Python, JavaScript and TypeScript; a container runner with no network for Swift, Java, Go and C++. The shape is below.
14. **Rate first, then the recap.** After the call the interviewer rates each competency from their own judgement, then opens Milo's evidence recap, may ask the coach where something was said, and then finalises the go or no-go and submits. The record keeps whether a rating changed after the recap. A submitted scorecard cannot be edited; a correction is a new version with a reason. An interviewer cannot see another interviewer's scorecard for the same candidate until their own is in. (owner: this ordering limits anchoring on Milo's summary; the alternative is the recap first.)
15. **Review.** The recruiter sees submissions as they arrive. A debrief page shows a candidate's rounds side by side: scorecards, recap, recording. The hiring manager decides the stage (advance, hold, reject) with a reason; the recruiter schedules what follows.
16. **Scheduling is a time, not a calendar.** The recruiter sets a date and time on the interview; "Upcoming" is a table sorted by it. No availability, no calendar integration, no email in this plan. The interviewer's "you confirm it" is Accept or Decline (with a reason) on the assignment.
17. **Retention.** Media (recording, transcript, code log) 90 days by default; decision records (scorecards, consents, the log of what Milo showed) four years by default; both set per deployment. A candidate's deletion request removes their media within 30 days and leaves a deletion log; the decision records stay for their period, with the candidate's contact details removed. (owner: the defaults.)
18. **Money.** A new spend source, `interviews`. Milo's listening, the coach's calls, speech and runs are held against the opening, with a cap per interview. How an opening carries a budget is settled in the first phase (row I0.6).
19. **Mock first, with two known limits.** Every behaviour walks headlessly with the scripted session, the scripted coach and the mock executor before anything touches a provider. Two things do not exist in the plain mock world today: shared editing and recordings. Row I0.7 decides how the pad is carried and walked (over the middleware's own gateway, or a walk that starts a local gateway); the record page is walked on a seeded recording stand-in, and a real recording is checked by hand on the social profile.
20. **Panels.** One lead interviewer, and up to two more panel members assigned to the same round who may join the call. Only the lead gets Milo's prompts. Each panel member submits their own scorecard.
21. **The room is a call first, with one side pane (owner, 16 November).** The interview room fills the window: the library's call layout (the hangout grid of video tiles, the way initiative huddles look) takes the space, and one pane sits on the far right. In a behavioural round that pane is Milo's context for the panel (the plan, the kit's competencies, Milo's notes). In a technical round it is the code pad, with the run output under it. It is built from the tenant layouts that exist, not a new frame: the portal shell (`AppShell`, the section rail collapsed while the call is live), the library's call composites that initiative huddles and meeting rooms already use for the tiles and controls, and the shell's right column (`SidePane`) for the pane. The call's controls and Milo's prompts live in the shell footer on the same model as a work call (`SocialFooter`: the library's `HuddleBar` and `MeetingToolbar`, Milo's bar controls and the footer prompt deck), with the interview's own elements in it (time left, End interview, the suggestion and its three answers) rather than a separate toolbar on the page. A primitive the room needs that the library lacks is added to the library first. The candidate sees the same layout without Milo's context: video, and the pad in a technical round. Milo's prompts stay in the footer (decision 8).
22. **A round names the competencies it assesses (18 November).** A kit's competencies are opening-wide, and each round lists the ones it assesses (`competencyIds` on the round, at least one, each in the kit). Every screen that lists a round's competencies reads them through one helper, `competenciesOfRound(kit, roundId)` in `middleware/src/lib/interviews/kit.ts`: the lead's panel in the room and Milo's coverage notes, the scorecard (each of the round's competencies must be rated; the kit's others are neither shown nor accepted), Prepare and Milo's plan (only questions for those competencies are offered), the recap and its "not covered", the debrief (its rows are what the application's rounds assess), the coach and the export. A coding round never shows or asks about System design. The kit editor gives each round a row of competency chips to tick; removing a competency unticks it everywhere, and the server's existing "in use" rule still keeps a rated one. Migration: none is run. The list is optional in the kit's JSONB document, so no column changes, and a round saved without one assesses every competency, exactly as before; the opening's read names every round's list, so the editor's next save writes it. Rows are never backfilled by guessing from the question bank, because a round's questions do not say what it is meant to judge. Submitted scorecards are never rewritten: a rating outside the round stays visible as rated and a correction may keep it, and the seeded kits name their rounds' competencies (the seed's mislabelled "System design" round with coding questions is now a Coding round).

### Safeguards the product has

These are features, each with a ledger row, not background reading.

- Consent before joining, asked separately for recording, transcription and Milo, stored with its time and the notice version (I2.3, I6.1).
- An interview can run without Milo or without recording when the candidate declines (I2.5).
- Milo shows evidence with a source on every claim and never rates or recommends (I5.2).
- Nothing is inferred from a face, a voice or a tone: transcript and code only (I3.3, I5.2).
- Milo says aloud only words the interviewer approved (I3.5).
- A log of everything Milo suggested, showed and said, with an export (I3.3, I6.2).
- Retention periods and deletion on request, with a deletion log (I6.3).

## The run interface

A run belongs to one interview. Both people see it.

Request: `{ runId, interviewId, language, files: [{ path, content }], entrypoint, stdin?, limits: { wallMs, memoryMb, maxOutputBytes } }`. `runId` is chosen by the caller and makes the request safe to repeat. The network is always off.

Status: `queued → compiling → running → succeeded | failed | compile_error | timed_out | memory_exceeded | cancelled | internal_error`.

Events, over server-sent events: `{ runId, seq, stream: 'stdout' | 'stderr' | 'status', data, at }`.

Result: `{ status, exitCode, compileOutput, stdout, stderr, truncated: { stdout, stderr }, timeMs, peakMemoryMb, backend, runtimeVersion }`. Output past `maxOutputBytes` is cut and flagged; the run goes on. One result per `runId`.

Defaults: 10 seconds, 256 MB, 64 KB of output, one run at a time per interview, 60 runs per interview. One pinned version per language, written on every result.

## The model

| Record | Holds |
|---|---|
| Opening | title, level, hiring manager, state, the kit: rounds (type, length), competencies with rubric anchors, question bank (prompt, competency, starter code per language), budget cap |
| Candidate | name, contact, résumé file, source, notes; never a user |
| Application | candidate and opening, current stage, history of stage decisions |
| Interview | application, round, type, lead and panel, time, state (`assigned → accepted → ready → live → ended → scored → reviewed`, or `declined`, `cancelled`; `ready` is accepted with a time set and questions chosen; `scored` is every panel member's scorecard submitted), chosen questions, invite token hash, call id |
| Consent | interview, notice version, three answers with times |
| Scorecard | interview, interviewer, ratings and notes per competency, recommendation (strong no, no, yes, strong yes), versions, whether ratings changed after the recap |
| Recap | interview, evidence per competency with sources, what was not covered; no score |
| Suggestion log | append-only: text, competency, shown, answer, spoken, model id, prompt version |
| Pad log | timed edits per person, pastes, snapshots |
| Run | request, status, result |
| Deletion log | what was removed, when, on whose request |

## Pages

Templates from the library: `CollectionPage` for lists, `DetailPage` for records, `MasterDetailPage` where a list and a record sit together.

| Who | Page | Shows |
|---|---|---|
| Recruiter | Candidates | table: name, opening, stage, next interview, last result |
| Recruiter | Upcoming | table by time: candidate, round, interviewer, state, consent |
| Recruiter | Openings, and one opening | the kit editor: rounds, competencies, questions |
| Recruiter, hiring manager | Candidate profile | header with the stage tracker; rounds list (interviewer, type, date, result, links); résumé; recordings; activity (consents, deletions) |
| Recruiter, hiring manager | Debrief | a candidate's rounds side by side; the stage decision |
| Interviewer | My interviews | to accept, to prepare, upcoming, scorecards due |
| Interviewer | Prepare | résumé, opening, kit; pick questions; Milo's suggested plan (advisory) |
| Interviewer, panel | Interview room | call, code pad, run output, plan pane, Milo's prompts in the footer |
| Interviewer | Scorecard | rate, then the recap, then go or no-go |
| Panel side | Interview record | recording, transcript, code playback, markers (questions, runs, pastes) |
| Hiring manager | My openings | candidates by stage |
| Candidate | Portal, outside the shell | invite landing, notice and three consents, device check, waiting room, interview room (video, chat, pad), ended page with how to ask for deletion |

## Cast (decided here)

Four seed users with a grant only in `interviews`, so isolation walks start from someone with nothing else. Ids collide with none of the existing seed users. Candidates are fictional and are records, not users.

| id | name | role |
|---|---|---|
| `u-greta` | Greta Lindqvist | `recruiter` |
| `u-hugo` | Hugo Marchetti | `interviewer` |
| `u-wen` | Wen Zhao | `interviewer` |
| `u-amara` | Amara Okafor | `hiring-manager` |

Seed content, one coherent story: three openings (a backend engineer, an iOS engineer, an engineering manager), about twelve candidates spread over the stages, six upcoming interviews, and four finished ones with scorecards, a recording stand-in, a transcript and a code log, so every table and page has real-looking rows on first load.

## Built so far

**16 November: phase 0 and the first page.** I0.1 to I0.5 are built, judged by `bash scripts/validate-interviews.sh --phase I0` and the walk `npm run journey:interviews` (in `portal/`). I1.1 (Candidates) is built, along with read-only versions of My interviews and My openings so each role lands on a real home; assigning, accepting and the bell (the rest of I1.4) are not. I0.6 and I0.7 are not started.

- The tenant is on in the mock world and off elsewhere unless `INTERVIEWS_ENABLED` is set; when it is off, `/api/interviews` answers 404. A record outside the viewer's scope also answers 404, so a URL cannot confirm that a record exists.
- No interviews role can use the voice navigator yet. The channel partition refuses everything until the call phases add channel families. The palette has no record search for the tenant.
- The seed story has 11 interviews rather than 10: one finished round has its scorecard still due, so that state can be seen. The iOS opening has no hiring manager, so Amara Okafor does not see it.
- The cast shows initials until portraits are made; their ids are listed as waiting for portraits.

**16 November, round 1 (six lanes in parallel).**

**16 November, round 2 (five lanes, prototype mode).** Built functionally, with type checks and unit tests only; the walks, judge rows and edge-case tests are owed to a later hardening pass. I1.4: a recruiter assigns a round (a lead and up to two panel members), each seat accepts or declines with a reason, and the recruiter reassigns before the call; declines are kept and shown only to the recruiter and the hiring manager; bells name the opening and the round, never the candidate. I1.5: a round's time is set or changed on the Upcoming page with the library's date-and-time field, and the seated hear of it. I0.6: the `interviews` spend source; the opening's cap covers the whole opening and a per-interview cap (default `INTERVIEWS_INTERVIEW_CAP_USD`, $10) covers each interview; an opening with no cap spends nothing; interview spend never counts against a person's own budget, and Work's spend report shows it only to the admin. I1.6 (server): one PDF résumé per candidate (`interview_resumes`, `INTERVIEWS_RESUME_BUCKET`), uploaded by the recruiter, read by anyone who can open the candidate, served inline in a sandbox; the seed has generated one-page PDFs. I2.1: the invite link `/join#<token>` (only the hash is stored; reusable until it expires 24 hours after the interview or is revoked; a new opening ends the earlier guest session); the guest has its own cookie and principal that every staff gate refuses; the guest's realtime token is built but not served until I2.2. The tenant is shown to people as Candidates; its id stays `interviews`. Round 3 drops the unused `interviews.invite_token_hash`.

**16 November, round 3 (eight lanes, prototype mode).** Functional, with type checks and unit tests; walks and edge cases are owed. I1.6 (portal): the résumé on the candidate's profile in the library's PDF viewer, with upload, replace and remove for the recruiter. I1.7: the Prepare page (questions, résumé, competencies); a round is `ready` when its lead has accepted, it has a time and at least one question (at most 8), and list rows follow the same rule. I5.6: a bell to the lead and panel 15 minutes before a round starts; the opening's cap is sent only to the recruiter, its hiring manager and the admin. I3.2 (staff half): only the lead invites Milo; the transcript and minutes are read by the lead, the panel, the recruiter and that opening's hiring manager; the opening pays; Milo has no tools in an interview; a Work session and an interviews session cannot reach each other's calls. I2.2: the lobby family `interviews:interview:<id>` with one seat rule for the call, presence, chat and media; the guest's realtime token is served behind `INTERVIEWS_GUEST_REALTIME` (on only in the mock world), loaded from the invite, never the directory; platform-api refuses a guest token everywhere but its own interview's video session (merged there). Deploy order: platform-api first, then this with the setting off, then the setting on. I2.3: the candidate's notice (version 2026-11-16.1) and three separate answers kept with their history, the device check, the waiting page; a guest may knock only when the current notice is answered, and Milo hears a guest only when the transcript and Milo were both accepted. The notice promises retention and deletion that row I6.3 enforces; it does not go live before I6.3. I2.4 (the panel's side, decision 21): the room fills the page with the call tiles, the shell's right pane holds Milo's context (or the coding questions, read-only until the pad is installed), and the footer call bar carries time left, End interview and the lead's Admit prompt; in an interview the footer drops sharing, rooms and reactions.

**17 November, round 4 (seven lanes, prototype mode).** I2.4 (candidate): the candidate's room under `/join` on the same call runtime (tiles, the library's call bar, the call chat in the right pane), and an ended page with how to ask for deletion; a guest's every recheck now needs its live session's tag. I2.7: the lead and up to two panel members hold the call, its chat and presence; a reassigned member loses it. I2.5: what each combination of the three answers runs with; a declined transcript means no Milo in the call at all; the recruiter gets a bell and a Consent column on Upcoming; the answers appear on no scorecard, debrief or list. I2.6: an interview is recorded only on the BFF's decision (`/recording-decision`), played only on its answer (`/recording-access`), with no share links; platform-api asks both and records nothing when it cannot ask. I3.3: the coach (Amazon Nova Pro by default, a scripted stand-in in the mock world) suggests one question at a time, tied to a competency and quoting the transcript; a guard drops any suggestion that rates, recommends or touches a personal trait; at most 20 per interview, one per 90 seconds; only the lead sees them. I3.4: the suggestion is a footer prompt (I'll ask it, Have Milo ask, Skip); Have Milo ask posts the words to the call chat, not yet aloud. I5.3: the scorecard (each competency 1 to 4, a recommendation, a summary; corrections are new versions with a reason); an interviewer reads the others' only once their own is in. I6.3: retention sweeps (media 90 days, records 4 years) and deletion on request from the profile, with a deletion log. Before the notice goes live: platform-api's erase route deployed, the meeting assistant's 30-day transcript sweep made to skip interview calls (the interviews sweep keeps them 90 days), reasons written on stage moves redacted on deletion, and a signal for a deletion request open past 30 days. Decided: in an interview call the candidate's chat shows only the questions the lead approved for Milo; Milo's other lines are panel-side.

**17 November, round 5 (eight lanes, prototype mode).** I5.1: the interview record page (the recording through platform-api's panel-only playback, the transcript, markers); interviewers may read it before they score. I5.2: Milo's recap, opened only after the reader's ratings are stored, every statement quoting a candidate's line; a recap that judges is rejected whole (three attempts); the scorecard records whether a rating changed after the recap. I5.4, I5.5, I5.6: the debrief side by side, the stage decision by that opening's hiring manager only (with a reason, never edited; a decision closes corrections), and the scorecard-due, submitted, every-scorecard-in and decided bells, none naming the candidate. I3.6, I3.7: the panel's live transcript and Milo's notes in the room's pane, and the lead's private questions to Milo, answered only from quoted lines; judgement questions get one fixed sentence. I3.10: Milo's suggested plan on Prepare, from the kit only. I6.1, I6.2: the consent records on the profile (answers to the recruiter; to the hiring manager only that the notice was given) and the recruiter's export of what Milo showed. The panel's own notice: Accept waits until the interviewer has read the current version. The recap and private answers are kept with the records (four years). Before the notice goes live: platform-api's erase route deployed, and the standalone gateway on the social profile filtering a guest's call chat as the middleware does (or refusing guest tokens). Done in round 5: Milo's 30-day sweep skips interview calls and the interviews sweep removes them at 90 days; stage-move reasons become "Reason removed." on deletion; a deletion past its date shows as late and rings the opening's recruiter once; the candidate's chat shows only people's messages and the questions the lead approved. Three system prompts (the recap, private answers, the plan) are written and not yet read by the owner. I3.9 estimates on Nova Pro: a suggestion about $0.002 to $0.005 (at most about $0.10 an interview), a private answer about $0.008 (at most about $0.12), a recap about $0.01 an attempt (worst case $0.16 for three).

**17 November, round 6 (five lanes, prototype mode; the last feature round that needs nothing from the owner).** The standalone gateway (realtime-examples `cef92bfe`) refuses an interview guest at the connection, on every bearer HTTP route and on every channel; interviews with a candidate run on the portal's own gateway only, and the social profile must run an image built from that commit or later. After the call, a seat that has opened the recap may ask Milo where something was said (quoted lines only, 10 per person). I6.4 is finished: `INTERVIEWS_SOON_MINUTES` (5 to 120, default 15) and `INTERVIEWS_REQUIRED_CONSENTS` (recording, transcription, milo; default none): a declined required part is stored, but the guest cannot knock or be let in, the candidate sees a held page, and the recruiter is told; `lib/interviews/settings.ts` lists every setting. The panel's notice is offered again on My interviews after a new version, blocking nothing. Tidy: `interviews.invite_token_hash` is dropped; Upcoming's time editor sits above the table; seeded interview ids are random. I3.9 and I4.6 are answered below. Decided: an interview's listening is limited to the round's minutes plus 15 (not the meeting assistant's 60 to 180), which keeps the worst case near $5.40 and lets the default per-interview cap fall to $6. Before the notice goes live, add: the notice's "Saying no" paragraph must say that a deployment may require a part (a new notice version), since it now reads that the interview always goes ahead. Owner decisions still open: the listener (Transcribe recommended), the first run backend (AgentCore Code Interpreter recommended), the CodeMirror install for the pad, the speech provider, and reading the notice and the three system prompts.

**17 November, UI round 1 (six lanes, plus the library).** The room follows decision 21: once the lead joins, the call fills the page, the primary rail folds and the trail and gutter go, and one far-right pane holds tabs (Pad, Questions, Milo, Chat in a technical round; Plan, Milo, Chat in a behavioural one); the shell's own chat pane never opens beside it, and the footer stays one line at 1280 with the time counted from the join, the consent chip and the admit prompt. Rows I4.2 to I4.5 are built, not yet judged: the shared pad (`pad/InterviewPad.tsx`, the library's `CodePad` on `doc:ivpad:<id>`) with named carets, a shared language and the lead's Insert a question; Run, Cancel and the library's `CodeRunOutput` on the mock executor (`lib/interviews/runs/`, 60 runs an interview, $0.0017 a run assumed, one event stream with resume); the pad log (`interview_pad_events`, edits, pastes, snapshots; the panel sees the candidate's pastes while live); the coach reads the pad's last snapshot and the last run. The candidate's technical room has the same pad and runs with Pad and Chat tabs. A candidate who arrives after the lead joined may now give first answers to the three questions (stored answers still cannot change). Trails follow the viewer's role. ui-components 2.535.0 adds `CodeRunOutput`, `CodePlayback`, a stacked `SplitPane`, a seek handle on `RecordingPlayer`. Not seen yet: call tiles (the mock world has no media server) and a three-person call. Known: the candidate's footer counts to the seeded start time rather than from the join.

**17 November, UI round 2 (five lanes, plus two library releases).** Spoken Milo (I3.5, I3.8) is built on Work's own live session, relay, gate and footer controls (decision 9): "Have Milo ask" and the candidate's two fixed requests are logged (`interview_said_log`), posted with the approved mark, then said as approved words, relayed only when the session's own transcript equals the text, one at a time; nothing the model says on its own reaches the candidate. Proven on the scripted session; the live provider speaking the words verbatim is unproven until a working key (the owner's $10 test budget; about $0.25 for the test in `ui/r2/speak` notes). Only the lead holds Milo's controls. The candidate's portal is one centred frame with a four-step strip; the waiting page says who and when; their room uses the panel's layout with one pane (Pad and Chat in a technical round). The record page plays the recording, the code (`CodePlayback`) and the transcript on one clock with question, paste and run markers; all five finished interviews carry a full record. One trail on every round page (`FlushDetailFrame`); the debrief is one table per application; a submitted scorecard reads back; interview calls say "call". Upcoming fits 1280, My interviews has five tabs, a live round shows Live now and Join, and recruiters can add a candidate (`POST /api/interviews/candidates`). ui-components 2.536.0 fits call tiles to the stage and 2.537.0 adds DataTable column groups, a sticky first column and wrapping rows, a SidePane that keeps its minimum on resize, a centred PageFrame column, and a call-noun provider.

**17 November, UI round 3 (five lanes).** The first three-person call runs on both sides: every bar says how many joined, a panel member has none of the lead's controls (no Invite, End, admit, Have Milo ask or Dismiss), tiles carry names, Milo's speaking mark reaches all three, and a candidate who leaves can join again. Live video tiles are still unseen (the mock has no media server; the reference sheet's E-14 draws one to four tiles at the real stage sizes; to see real tiles run the `social` profile with three browsers). The seed has a live round (Kwame Asante's coding round, Hugo leading, Wen on the panel, two runs) and the desks show it first with Live now and Join. The candidate's profile is tabs (Rounds, Résumé, Recordings, Activity) beside a candidates rail that follows the viewer's role; an open opening sits beside the Openings rail; My openings has counted stage tabs and its names always open the profile; Prepare is one view with the résumé beside the questions and Milo's plan button in view; the debrief uses the library's grouped columns; Assign a round and the candidate's steps use the centred column, and the candidate's pages take the tenant's accent. Walk owed to UI round 4: I0.5b and I1.2 still expect the old desk (the live round first, My interviews in tabs, Stage history on the Activity tab). Library queue: DataTable column minimum width, visible DetailSection actions, cross-kind marker spacing, rail scroll-into-view, the stepper's accent. Server follow-up: the guest's room read should name the whole panel.

**17 November, UI round 4 (the look-check; row E3 in part).** Every staff page was measured as the role that uses it at 1440 and 1280 (`INTERVIEWS_STAFF_ROUTES` in `portal/e2e/route-inventory.ts`, 17 routes): findings fell from 361 to 195, and Prepare, the submitted scorecard and the room measure clean; what remains is the library's (form hint and transcript contrast, 41px wrapping rows, toolbar tab height, the record's 10px marker letters) or an audit rule that does not fit the page. The candidate's steps and both rooms were measured in 29 states: no sideways scroll, nothing cut, one-line bars; the device check says call. The walk reads the tabbed desk and the live round, and steps I0, I1.1 and I1.2 pass (12 of 12). ui-components 2.538.0: record rails scroll to the open row, the debrief's columns keep a minimum width so the competency column pins, and the candidate's step strip takes the tenant colour. Open: the full story walk (the walk lane stalled; its first commit is in), a live three-person call on the social profile, and the notice's use of the word scorecard (the owner's reading).

**17 November, hardening wave 1 (the door, after the call, records; prototype mode is off from here).** Each lane wrote its rows' walk pieces, judge pieces, access tables and edge tests, and fixed what it found. The door (I2.1 to I2.7): a late candidate whose stored answers still stand gets "Back to waiting" and the lead's Admit reaches them without a reload; inside the tenant a member without the action reads not-found, never forbidden (`lib/interviews/gate.ts`; the tenant gate itself still answers 403); turning a guest away, revoking or replacing the link and ending the interview clear the gateway's verdict cache at once; the technical pane holds 560px. After the call (I5.1 to I5.5): recap attempts are stored (`interview_recap_attempts`), so the three-try limit survives a restart; the recap guard enforces its five limits (no completeness or kit verdicts, Milo's words in the round's language, no repeats, a statement must be on the line it cites, the candidate's own words up to four per competency); a reviewed scorecard says why it cannot be corrected; interviewers cannot tell a declined transcript from a failed recap. Records (I6.1 to I6.4): every interviews table has its row-level rule (the static check counts them), one email per opening is a unique index, the record page says why code is gone, the deletion log names each kind, the export carries what Milo said aloud.

**17 November, the first live run (real video, the provider's live session, the owner's local stack).** The whole interview was played with two browsers on fake cameras and microphones against the local video server and the meeting assistant's real session, and repaired until it passed: one tile per person and matching counts (the guest's media id is joined to its roster person in `portal/src/lib/callTileMerge.ts`, a workaround for a library bug noted below); the candidate's audio is bound to the candidate by the guest's own admitted session (`POST /api/interview-invite/media/participant`: own id only, admitted, live, a seat in this call, transcript accepted; turned away, revoked or ended removes it); Milo says approved lines aloud (the line is sent as text to read aloud word for word, and the match waits until the line has finished; a paraphrase is still withheld); overlapping speech is stored without a speaker rather than credited to the wrong one; the fixed refusal is posted once per asker until Milo has said something else to them, and names the candidate; the candidate keeps the pad when the call fails; the record joins split lines when shown and its header and clock use `interviews.started_at`; a refused model call books no spend. Measured: "Have Milo ask" and the time sentence relayed, "what is two plus two" unanswered, both speakers credited correctly. Cost of all runs: under $0.50 of the $10 test budget. Not proven locally: the recording on the record page (the local video server cannot notify platform-api inside its container). That cause was wrong; see the open list after the pass.

**17 November, hardening wave 2 (the desk, Milo live, the pad and runs and voice, the look).** The desk (I1.1 to I1.7, I5.6, Add a candidate under I1.2), Milo in the call (I3.2 to I3.7), the pad and runs and spoken Milo (I4.2 to I4.5, I3.5, I3.8) and the candidate-side measure (E3, `E3-door.mjs`, 26 states) have their pieces. Repaired on the way: no seat on an interview call reads not-found on Milo's state; Esc on a suggestion counts as Skip; the lead's bar re-reads the candidate's answers; Milo's notes count from the real start; nobody edits the pad after the end; a body over the limit is a 413; two plan drafts in one tick make one model call; a not-found candidate reads "Candidate not found"; an ended interview survives the candidate's reload; a removed résumé leaves the page; a refused stale save keeps its message; the candidate never receives a panel member's name on the pad (the gateway renames their caret "Interviewer" and trims presence, `lib/interviews/pad/guest-view.ts`); the "Milo asked it aloud" receipt shows. The judge through phase I6 is green on every walked step, and the three reds that predated the pass (I0.2 twice, I1.2) are gone. Decided: a candidate's cookie travels only on `/api/interview-invite`, so on any other route the candidate is an anonymous caller and gets the anonymous answer.

**17 to 18 November, hardening wave 3.** The gated SQL suites run against a real Postgres (the live run found an insert that named `started_at` without a value, which only a real database would refuse), the four small model callers fold into one seam (O-182), and the isolation sweep (E2) covers every route, channel, the pad, Milo's call routes, the export and the record for other tenants and for a guest. The lines in platform-api, realtime-examples and realtime-modules are fixed in worktrees of those repositories by this pass (no other session owns them). Then E1 and E4.

**18 November, E4 lane C (who may read what; findings 29 to 38).**
- 29: an interviewer's profile read carries no stage history, so never the hiring decision or its reason (scope.ts `mayReadStageHistory`: recruiter, the opening's hiring manager, admin); the page hides the empty section.
- 30: a scorecard requires only its round's competencies: those its chosen questions gather, else its round type's bank, else the kit (scorecard.ts `roundCompetencyIds`); the rest are optional, "Not seen in this round"; the recap open follows the same rule.
- 31: the candidate's header is "<role> interview" ("Interview" before the role is known), never the staff tenant's name; no company name exists in the data, so none is shown.
- 32: the candidate reads the lead's name and nobody else's: waiting page, the lead's tile and the roster (the room's read carries the lead's call id, which the call's frames already carry), the call chat (the server renames another panel member "Interviewer" for a guest reader) and the pad.
- 33: in an interview Milo's notices say "writes notes for the interview panel only" (a policy's `minutesWording`); the acknowledgement is still asked of someone who read the panel notice (it consents to this call's transcription, not to the notice).
- 34: Milo's line on the candidate's side is one line that wraps; a repeat re-announces the question instead of adding a copy.
- 35: inside the 10 s limit a request is still answered in text; only the voice, the log and the chat post are held.
- 36: the ended page draws no step strip.
- 37: the lead's idle room shows one fact row "Off for this interview: recording, transcript, Milo" listing only what is off (decision 5); lane B places it in InterviewRoomPage.
- 38: a recap answer's source reads the record's clock ("at 0:07"), linking to the record with `?at=<seconds>`; the record page's seek on that parameter is lane B's.

**Open after wave 2 (pinned as failing tests or findings, not yet repaired).**
- ~~Decision 6: the coach guard and the Ask pre-check let through some paraphrased or non-English judgements ("Should we hire them?").~~ Closed 17 November by the judgement detector (see decision 6); the pins are plain tests now.
- ~~Milo's speech reserves no money against the interview's cap.~~ Closed 18 November: every line said aloud (approved words, the candidate's buttons, a spoken request's held answer) first holds $0.01 under part `speech` and releases it after, since the listening period's minutes book the audio; a refused hold keeps the line in the chat, unsaid (`speak-money.test.ts`).
- ~~Past 20,000 pad events the snapshots stop with the edits, so the record's playback freezes.~~ Closed 18 November: past the event cap edits and other kinds are refused while snapshots keep landing under their own cap of 400, so a log holds at most 20,400 rows (`store.h8.test.ts`).
- ~~The candidate's request detector reads six phrases as "repeat" or "time" (harmless: held text only).~~ Closed 18 November: the detector reads the whole utterance (a request with at most a greeting, Milo's name, "can you" and "please" around it), so a sentence that only contains the words gets the fixed sentence (`detector-limits.test.ts`).
- ~~A "starting soon" bell can repeat after a restart on the real notification store (O-043).~~ Closed 18 November: the bell's id (round, person, instant) is its dedupe key, read back from the person's inbox before ringing, so a restart inside the window does not ring again; an unreadable inbox still rings (`soon.test.ts`).
- ~~Seed ids for candidates, applications and scorecards wait on the reseed script (O-189).~~ Closed 18 November: renamed to random ids (`cand-`, `app-`, `sc-` and the derived résumé `rf-` ids) in the fixture, the walk's seed table and pieces, the findings table, the route inventory and every test in one commit (`interviews-seed-ids.test.ts`). A local Postgres seeded before this keeps the old ids until it is reseeded.
- ~~A candidate who accepts the transcript but declines Milo is not listened to.~~ Closed 18 November: the transcript accepted is enough to be transcribed (`acknowledgedElsewhere`), and with Milo declined nothing of Milo's uses the candidate's lines: the coach, private answers, recap and notes already refuse or read the panel only, and a new policy hook, `modelReadsSpeaker`, keeps their lines (and any line without one speaker) out of the live session's context, the minutes and the decision checks. The candidate's own two requests (buttons and spoken) are still answered from held text whatever the consent: answering them is not Milo reading them (`milo-policy.test.ts`, `milo-policy.H3.test.ts`).
- Library (ui-components): the dock floats over the foot of a column at 900px; `SplitPane` rounds a pane's share to 0.1%; cross-kind marker spacing on the record; the list in `scripts/validate-interviews.d/E3.findings`. realtime-modules: `useLVSHangout` cuts a media id at its first colon.
- The owner's: 401 or 403 for a guest at the tenant gate; the notice wording and Milo's three prompts.

**Decided by the owner, 17 November.** The listener stays the meeting assistant's live session (the same provider session that speaks); the Amazon Transcribe listener in the I3.9 answer is a costed alternative, not a pending choice. Code runs get a real backend locally: a Docker runner with no network behind the `Executor` interface (the container runner of the I4.6 answer, used for every language on a developer's machine); AgentCore Code Interpreter remains the deployed path for Python, JavaScript and TypeScript. Fixes owed in platform-api, realtime-examples and realtime-modules are made by this pass in worktrees of those repositories.

**18 November, the pass closes (E1, E4, the exit).** The judge through phase E is green on every row it judges (48; I3.9, I4.1, I4.6 and E4 are written answers, not judged), except E2's O-094: the platform-api pin under `socialSources` in `scripts/docker/document-workspace-sources.json` predates the guest fixes, and that pin feeds the cloud image build, which the deploy machine owns. E1 walks the whole story in one pass (20 steps, technical then behavioural, from adding a candidate to the decision). It found that a candidate added through the page never left `applied`; assigning their first round now moves them to `interviewing`. E4 read every role's day and the candidate's visit and found 49 things (one blocker: a recruiter's Join on a live row opened "Interview not found"), all repaired in four lanes. Real Postgres found three defects the mock hides: `meeting_assistants.call_id`'s pattern used a repeat count above 255, so every insert failed; four columns had no `ALTER` for existing tables; the row-level test checked nothing. All three are fixed, and the 14 SQL lines pass on PostgreSQL 16 with security enforced on all 18 tables. The four small model callers share one seam. Fixes made in other repositories and pushed to their main: platform-api refuses a guest named in a signed on-behalf-of request and agrees with the video server's recording decision; realtime-examples refuses a guest's document grant on an open socket; realtime-modules strips only `:screen` from a media id (not yet released, so the portal's tile merge stays). A recording erase now signs as `aws-agentcore`. Code runs have a real local backend: `INTERVIEWS_RUN_BACKEND=docker`, a fresh container per run with no network (I4.6 answer). The full middleware suite: 12,162 passed, 0 failed (the exit bar was 11,621).

**Open after the pass.**
- The owner's: the notice wording and Milo's three prompts.
- ~~The deploy machine's: move the `socialSources` platform-api pin to the guest fixes (E2 O-094).~~ (closed: the pin in `scripts/docker/document-workspace-sources.json` now names the platform-api head that has mid-call interview recording)
- A realtime-modules release, then drop `portal/src/lib/callTileMerge.ts`.
- The recording on the record page, proven 18 November on a local media stack (walk piece `I5.1-recording`, step I5.1r, run only when the walk is pointed at a platform-api and a media server). The media server tells platform-api about an interview's recording the way it does for a huddle; it only needs a webhook address it can reach. Two faults were in this repository and are fixed: in the mock world the record read only knew the seeded stand-ins, so the page never asked platform-api for a real recording (it now asks whenever a platform-api is configured for the browser), and a video still being saved read "There is no recording" (it now reads "Saving the video…" and asks again every 5 seconds, as a huddle's recording does). Still open, in other repositories:
  - ~~platform-api decides whether a call records once, when the call is made. The lead normally starts the call before the candidate has answered, so the decision is `interview-consent-missing` and the interview is not recorded. The walk piece has the candidate answer first.~~ (closed: the ledger records mid-call interview recording in platform-api, D-5)
  - The candidate's media join is refused (404 `guest_out_of_scope`): realtime-modules' call sends the lobby again as `documentId`, and platform-api's guest rule refuses any request that carries it. In the walk the lead's call is recorded alone.
  - The social profile's platform-api image predates the interview recording rules (listing an interview's recordings answers 403), and its webhook address names the compose service, which a media server on the host cannot resolve.

**Decided, 18 November (iv-gaps).**
- **A guest at the tenant gate is 401.** The product already answered a candidate's browser 401 (no session; the guest cookie is scoped to `/api/interview-invite`) and a guest cookie carried by hand 401. Only the development mode answered 403, because a cookie-less caller there became the demo identity, an orgiq session. The tenant gate now answers that stand-in for "no session" 401 too (`lib/authz.ts` requireTenant), and the route tests that modelled the guest as a staff session with a `guest` role now give it no staff session, as `lib/session.ts` does, and expect 401.
- **The candidate's room read keeps the lead's call id (E4 #32).** The client needs it: with more than one interviewer in the call, only the id tells the candidate's tiles which one carries the lead's name (`guestRoomNameFor`). It adds no exposure, because every seat's id already reaches the candidate's browser in the call's participant list. No change.
- **Every notice version keeps its text (E4 #45).** `NOTICE_VERSIONS` in `lib/interviews/consent/notice.ts` holds each published version, append-only, with the current notice last; the export prints the text of the version an answer was given under, and a test pins each published version's words. The earlier seed change was reverted because the export kept only the current text; that cause is now gone. The seed still answers under the one real version: inventing an earlier notice to date the seeded answers would be a fake record, and the seeded days are relative, so the gap closes on its own once the notice is older than the seed's oldest answer.
- **Seeded suggestion and Milo-log ids are neutral** (`sg-…`/`ml-…` in the shape the services mint), with no first names.

- **I0.7:** answered below.
- **I1.2, the candidate profile:** header, the stage tracker, the rounds with results the viewer may see, and the stage history. Names in every list link to it.
- **I1.3, openings and their kits:** the Openings table, an opening's page, the kit editor and a New opening page.
  - The recruiter writes under the existing `ManageCandidates` action, which already covers openings.
  - Each opening has a revision; a save made from an older revision is refused, so nobody overwrites someone else's changes unseen.
  - A round, competency or question already in use cannot be removed.
- **I1.8:** the Engineering Manager opening has a behavioural kit.
- **I3.1, the policy seam in the meeting assistant:** in place, with only the default policy registered. I3.2 must also widen the meeting-assistant routes' tenant gate, grant `InviteMeetingAssistant` to the interviewer role, and add the `interviews` spend source.
- **Library (ui-components 2.532.0):**
  - `DateTimeField` and `RatingInput`, the library halves of I1.5 and I5.3.
  - `CodePad` on its own subpath, which is I4.1: CodeMirror 6 on a shared Y.Text with named carets, seven languages, and paste and edit reports.
  - `PdfViewer`, the library half of I1.6.
  - CodeMirror and pdf.js are optional peers, so the portal installs them the first time a page uses either. That install happens in the foreground.

The judge's pieces live in `scripts/validate-interviews.d/` and the walk's in `scripts/journeys/interviews/`, one file per row.

## Milo's recommendation on the scorecard

Owner's request, 18 November 2026: the scorecard should read at a glance, with stars for each rating, the evidence shown rather than hidden, and Milo's recommendation as a coloured pill. The owner wrote "pass or hold or keep"; that is ambiguous (pass can mean let through or turn down), so the labels are plain: **Advance** (green), **Inconclusive** (yellow), **Don't advance** (red).

This narrows decision 6 for the scorecard only. The recommendation is not a model's judgement: no model is asked, and nothing Milo writes (the recap, the coach, the private answers) changes or is checked differently. It is a fixed rule in the portal (`portal/src/lib/interviewsMiloAdvice.ts`) over the ratings the interviewers gave and how much of the round the recap's evidence covers. The owner wants it to read as Milo's recommendation, so it keeps the heading "Milo recommends" and the pill; the one sentence under it gives the deciding reason, then says the recommendation comes from the panel's ratings and the transcript evidence and that the panel decides ("Rated 3.5 of 4 on average across 4 competencies. From the panel's ratings and the transcript evidence; the panel decides."). With no recommendation there is no "Milo recommends" heading and no pill: the page says "Milo has no recommendation yet" and the reason. The person still makes the go or no-go.

The rule, in order (the kit rates every competency 1 to 4):

1. The lead interviewer's scorecard not in yet (a panelist's alone never yields a recommendation; the page reads the round's lead from the server), no ready recap, a competency the round requires that nobody rated, or evidence in the recap for fewer than half of the required competencies: no recommendation, and the page says why.
2. Each competency's score is the average of its ratings (the viewer's own scorecard while it is being filled; once submitted, every submitted scorecard for this round the viewer may read). The overall score is the average of those.
3. **Don't advance**: overall under 2.25, or two or more competencies under 2.
4. **Advance**: overall 3 or more, no competency under 2, and evidence for every required competency.
5. Otherwise **Inconclusive**.

The rule keeps at most two reasons, the deciding one first ("Below the bar on Clarity.", "No evidence in the transcript for Design.", "Rated 3.5 of 4 on average across 4 competencies."). It is shown only after the ratings are recorded (the recap step onwards, a submitted scorecard, or a reader's view), never while the person is still rating from their own judgement.

Each rating reads as stars on the kit's scale (★★★☆ for 3 of 4) beside "3 of 4" and its anchor sentence in words. Each piece of evidence is a row with its transcript line and the quote cut to one line; it expands only when the quote was cut or Milo's statement says more than that the line was an answer. The stand-in's reporting sentences ("The candidate said this in answer to the question.") are never shown. The rating is still set with the library's `RatingInput` (a labelled radio group, keyboard and screen reader ready); a star input is queued in `docs/ui-components-queue.md`.

## Milo's interview tools

Owner, 18 November: "the ChatGPT live feature in Work has tools it uses to drive the UI. Extend this capability for this tenant so Milo can add things to the session." The tools are not one-off features. There is one registry, two triggers and one path.

**The registry.** Milo's server tools are a registry that knows no family (`middleware/src/lib/meeting-assistant/server-tools.ts`). A tool is one object, a `ServerToolDef`: its name, description and schema for the background agent, the inventory's words, and what the generic code asks of it (`writes`, `slow`, `maxArgsBytes`, `repeatWindowMs`, `mayAsk`, `run`). A call family registers its tools with `registerServerTools`, and its policy spreads in `serverToolPolicy(family)` for the seam's six tool answers. The interviews tools are one file each in `middleware/src/lib/interviews/milo-tools/` (`time-left.ts`, `repeat-question.ts`, `introduce.ts`, `pad-add-tests.ts`, `pad-add-import.ts`, `pad-add-helper.ts`), registered by `family.ts`. They are kept apart from `VOICE_TOOLS`, because the portal mirrors that list with one browser runner per name, and these tools run on the server. The inventory lists every registered family's tools as `serverTools`, with the family and whether each one writes.

| Tool | Arguments | Who may ask | What it does |
|---|---|---|---|
| `time_left` | none | anyone in the interview | says the time left |
| `repeat_question` | none | anyone | says the last approved question again |
| `introduce` | none | the lead (also the call bar's Introduce Milo) | says Milo's fixed introduction, once an interview |
| `pad_add_tests` | `cases[]` (up to 20, JSON args and expected values) | the lead; the candidate while the switch is on | checked cases at the bottom of the pad |
| `pad_add_import` | `lines[]` (up to 5) | the same | standard-library imports at the top |
| `pad_add_helper` | `what`, `code` (up to 60 lines) | the same | a standard-library import when the language has one, else a marked helper block at the top |

Next, not built: `pad_set_language`, `run_code`, `next_question`.

**Two triggers, one path.**
- An exact phrase for a tool with no arguments ("how much time is left", "repeat the question", "Milo, introduce yourself") runs it at once with no model.
- Anything else goes to the live model. It hands the request to its background agent, whose function call passes the orchestrator's checks (the asker, from the server's own transcript; the name lock; calls per request; argument size, which a family may raise, to 12 KB for pad tools) and then the policy's new `runTool`. That runs the tool on the server, with no browser turn and no confirm card.
- Every trigger ends in the one runner, `runServerTool`, which records how it was reached (`phrase`, `model`, `button`, later `typed`): the tool's `mayAsk`, the repeat window, one writing tool at a time per call, the run, then the line logged in the said log. The orchestrator posts that line with the approved mark and says it as approved words, under the speech hold. The call bar's Introduce Milo goes through the same runner and posts and says the line itself.
- An argument-free request heard by both triggers runs once.
- A request that no call answers gets one fixed sentence naming what that asker may ask. It is said after 4 s, or after 15 s once the model has handed the request on.
- A slow pad request (test cases about 6 s, a helper about 11 s) gets "On it." as soon as the hand-off is seen. An import (about 2 s) gets nothing.

**What reaches the pad.** The background agent writes the content as the call's arguments. There is no second generation call and no separate charge: it is the live session's own spend. The server only checks and inserts, against the pad as it is at that moment, in the pad's language then (never the agent's idea of it), through Milo's own pad seat (`pad/milo-seat.ts`, `pad/milo-writer.ts`, admitted by `admitPadChannel`). The text is typed in a few chunks with a caret named Milo at its end. Edits are credited to Milo in the pad log (side `milo`, kinds `tests`, `imports`, `helper`) and marked M on the record's playback.
- Test cases: read as bounded JSON data, deduplicated, and dropped when the pad already calls them. An expected value is written only when the question's hidden reference agrees with it (`milo-tools/references.ts`, Two Sum today). A case it disagrees with is dropped. A question with no reference gets inputs only, and Milo says the expected values are the coder's to fill in. The reference is an in-process check, not a run through the harness, because the mock runner cannot compute and a container run per request costs seconds. The call carries the number asked for (`count`) and about three spare cases; the server keeps the first `count` that are new and agree, so twelve asked is twelve written where it can be, and Milo says the real count when fewer pass.
- Imports: each line is read by the language's import grammar and the module must be on a standard-library allowlist. The server writes the line itself, after the pad's existing imports.
- Helpers: at most 60 lines, in the pad's language, and never naming the question's own function at all (a definition, an alias, an export). Every helper, whoever asked, needs a yes/no "is this the question's answer" verdict from the interviews text model: the code comes from a model that hears the candidate and reads the pad. The verdict is held and settled under the interview's `tools` spend part, at most 10 a round, and fails closed: no readable question, no verdict. A batch of test cases with a string over 24 characters is judged the same way. The scripted stand-in has fixed verdicts.
- Refusals are fixed sentences: "I can add test cases, imports or a helper, but I can't write the solution.", "The lead hasn't turned on pad help from Milo for this round.", and a few more in `milo-tools/deps.ts`.

**The film's phrasing.** "Milo, introduce yourself." (or the call bar's Introduce Milo, `interview-milo-intro`). The lead turns on "Candidate can ask Milo" (`interview-pad-milo-help-switch`). The candidate: "Hey Milo, it would be helpful to have another dozen test cases." The lead: "Hey Milo, Mateo wants to use an LRU cache for his algorithm. Can you just add it for him at the top, to import and save time?" Walk I3.11 drives the same words on the scripted session.

**Measured (18 November, four short real probes, about $0.17).** Every request heard produced the right call with whole arguments: 12 cases (626 bytes), the Python import, and a 26-line JavaScript LRU class (827 bytes). Speech end to call took 1.9 s for the import, 3.1 s for a small helper, about 6 s for a dozen cases and 11.5 s for the 26-line helper. The voice says a filler word and narrates after the tool's output. It is not relayed, but it holds the confirmation back. With the interviews rule (say nothing, not even an acknowledgement) and a tool output that says the same, a second probe (about $0.04) heard no narration after the output. One filler a request remained ("Okay, I'll see what I can do.", "I'll take care of it."). Milo's held line went out 1.05 to 1.09 s after the tool output and finished, word for word, 4.4 to 5 s after it. The two cuts this suggested are below. A schema with untyped items is refused by the provider, so case arguments travel as JSON strings.

**Review 1 (18 November) and what changed.** A Fable review found the branch not mergeable; every item is fixed with a test that fails on the code before it:
- A pad tool runs only when its request line is the asker's alone, carries Milo's name, and nobody else spoke before the work began (the lead's question and the candidate's words after it are no longer one request).
- No pattern looks at a pad line over 500 characters, the Java and C++ declaration patterns no longer backtrack, and a pad over 100,000 characters is not edited.
- JavaScript and TypeScript case blocks are each their own scope; imports go after a bracketed import group; a write that fails part way takes out what it typed and logs the attempt.
- Approved speech never runs ahead of the checked words (50 ms of audio per checked character while it streams); a line cut part way is recorded as partly spoken, with the words heard (`interview_said_log.spoken_part`).
- A refused call says the fallback at once, a call after the fallback does not write, and the wait counts from when the words ended.
- The session hears the pad change: a language change at once, with the pad's text sized to fit before it is fenced, as silent context (`session.thinking.append`); a change of text alone is never sent (review 2: on a timer it grew the session's context all interview). Measured: after such a note saying the pad was now JavaScript, the LRU request came back as a JavaScript helper rather than the Python import. A helper refused for the language does not use up the request's run.
- Milo's tools have their own spend part (`tools`) under the interview cap and per-round limits (12 pad changes, 10 verdicts); the scripted stand-in lives in `milo-tools/scripted.ts`, not `mock/`.

**The latency cuts (18 November, four more real probes, about $0.17 of $0.20).** Same two requests ("another dozen test cases", the LRU cache):

| | before | after |
|---|---|---|
| speech end to call | 4.5 to 13 s for the cases, 2.6 s for the import | 13.1 and 13.2 s for the cases, 2.6 s for the import, 6.3 s for a JavaScript helper |
| tool output to the confirmation starting | 1.05 to 1.09 s | 0.14 to 0.27 s |
| tool output to the confirmation ending | 4.4 to 5.0 s | 3.5 to 4.2 s |

The time to the call is the background model writing the arguments and varies run to run; neither cut touches it. Cut 1, kept: a server tool's call is answered with its continuation held back, so nothing is waited for and the confirmation goes at once; the continuation is sent when the line is said (or after 12 s). Sending none at all stopped the session taking the next request in two probes of two. Cut 2, not kept: the Live API documents no event that cancels the voice's own response, and an appended instruction to stop speaking at the hand-off still let a filler through ("Sure.") in the probe. The filler is never relayed in an interview (only approved words are), so the call does not hear it; one probe heard none at all.

**Review 2 (18 November) and what changed.** A second Fable review found one blocker and one high; items 1 to 6 are fixed, each with a test that fails on the code before it:
- No declaration pattern's whitespace crosses a newline, and the search reads at most the pad's first 20,000 characters (a Swift pad of 100,000 newlines took 5.7 s per search).
- The solution check is asked about every technical question of the round, and a helper naming any of their functions, in any language, is refused (a renamed function made the check judge the wrong question).
- A test batch goes to the check when any string in it has a space or is over 24 characters, or its strings total over 48.
- The pad note is sized to fit before it is fenced, and goes only on a language change.
- A Python import continued with a backslash is one statement; a bracket in a comment or a string does not close an import group.
- U+2028 and U+2029 are escaped in every string literal Milo writes.

**Known limits (review 2, not changed).**
- The progressive audio bound (50 ms of audio per checked character, against roughly 67 ms per spoken character) holds back about the last quarter of each approved line until the final transcript arrives. It does not leak unchecked words. Still to do: measure whether the hold is audible in a real film take, and make `heardPart` record only the words actually heard.
- A quiet speaker overlapping the asker, under `ENERGY_SHARE_MIN`, is not counted in the turn's speakers, so the single-speaker check (`clearlyAsked`) sees one speaker. `MAX_VERDICTS` is counted per process, not per cluster; the money stays bounded by the spend hold each verdict takes.

### Adding a Milo tool

A new tool is one object and one line in a list. Nothing in the orchestrator, the voice catalogue or another family changes.

1. Write a `ServerToolDef<Ctx>` (`meeting-assistant/server-tools.ts`) in its own file next to the family's other tools: `name`, `description` and `parameters` (what the background agent reads), `says` and `mapsTo` (the inventory's words), `writes` (true when it changes something: the clear-ask rule applies and it runs one at a time in a call), `spend` (the family's spend part it may hold, or null), `mayAsk` (yes, a fixed refusal sentence, or null for someone who is not one of the call's people), and `run` (the line Milo says, or null). Optional: `phrase` for an argument-free tool an exact phrase runs with no model, `slow` for the words that earn an "On it.", `maxArgsBytes` above the 4 KB default, `repeatWindowMs`, and `offered` to leave it out of some calls.
2. Add it to the family's `tools` list. For the interviews tenant that is `interviews/milo-tools/family.ts`. A new call family writes a `ServerToolFamily` (its lobby family, tenants, `context`, `backendInstructions`, `whatICanDo`, `log`), calls `registerServerTools` with it, and spreads `serverToolPolicy(family)` into its meeting assistant policy.
3. Give the scripted session a rule for it (`addScriptRules`; interviews keep theirs in `milo-tools/scripted.ts`) so the tool can be driven without a model.
4. Copy `middleware/src/lib/meeting-assistant/__tests__/server-tools.test.ts`: it registers a throwaway family with one tool and drives it through the orchestrator with the scripted session. Then run `node scripts/voice/inventory.mjs` to list the tool.

## I0.7 answer

Written 16 November 2026 from this repository's code, the installed packages, and (read only) platform-api, realtime-modules and live-video-streaming. The websocket-gateway checkout has no source to read. Where this answer and "What exists" disagree on shared editing, this answer is the newer reading.

### The pad's shared text

**Decision: the middleware's own realtime gateway carries the pad.** realtime-modules already ships the CRDT service that the document gateways run (`collabDocs`, lifted from websocket-gateway). The middleware already serves a realtime gateway on `/ws` everywhere except production, and in production when `REALTIME_GATEWAY` is on. It is the socket the journeys use, and the one the interview's call, call chat and presence will use. The pad is one more feature on that socket: document `ivpad:<interviewId>` on channel `doc:ivpad:<interviewId>`. The client is the library's `GatewayProvider` through `useYjsDoc`, on the socket the portal already holds, and I4.1's editor binds to its `Y.Text` and awareness. The proof is built: `middleware/src/lib/interviews/pad/` plus two hook-ins, the feature in `lib/realtime-gateway.ts` and the `doc:` namespace in `lib/gateway/authority.ts`. Its test, `pad/__tests__/pad-proof.test.ts`, connects two people over a real socket, has both type at once and checks that they converge; it also checks that carets cross, that a late joiner catches up, and that everyone without a seat is refused.

The options, priced:

- A small y-protocols relay under `/api/interviews`. This needs a second socket path through the upgrade guard, its own token check, a client provider written from scratch (`y-websocket` is not installed), and a protocol nothing else speaks. The candidate would hold two sockets with two admissions. Not chosen: it rebuilds what the library ships.
- The walk starts a local gateway. websocket-gateway is a container in the social profile, and the walks never start docker. Not possible here.
- Production on websocket-gateway with a document grant, and the mock world on the relay. That is two carriers, and the walk would prove only the one production does not use. The candidate would also need a document grant, and websocket-gateway's session callback would have to know guests. Not chosen.

**Checks.** Two checks guard every action, and both must pass:

- The CRDT service's document hook allows only a pad's channel, and only reading, editing and carets. Creating, deleting, restoring, saving versions, renaming and seeding are refused.
- The gateway's authority sends every `doc:` name to `admitPadChannel`. That function reloads the principal and requires all of these: the socket is in the interviews tenant, the role holds `ViewInterviews`, the round is technical, and the caller is its lead or on its panel. It then reloads the principal again.

The decision runs on every subscribe, every edit and every delivery to a recipient. The recruiter, the hiring manager, interviewers on other rounds, other tenants and behavioural rounds are refused. So is any other `doc:` name, and so is everything while the tenant's flag is off.

**What it costs to stay in step with production.** The service, the wire frames and the client are the library's, so they move with the realtime-modules pin. What stays with this repository:

- Storage. Snapshots are in memory now. A deployment that keeps a pad across a restart, or runs more than one task, needs the library's Dynamo snapshot store and a Redis hot cache. Until then pads live under the gateway's existing one-task safeguard. The durable record is the pad log (I4.3).
- Per-delivery cost. Each delivery lists the tenant's interviews, so I4.2 adds a read of one interview to the store.
- Removed panel members. With `REALTIME_AUTHORITY_CACHE` on, a removed panel member keeps a cached yes for up to the cache's maximum age (5 seconds by default). I4.2 either drops pad verdicts when a panel changes or marks pad names uncacheable.
- Interview ids must stay at 40 characters or fewer, because the library caps a document channel at 50.

### The guest's seat

What exists today:

- The token bridge, `GET /api/session/realtime-token`, mints a 10-minute HS256 token from a signed session.
- The middleware's gateway admits a socket on that token.
- platform-api verifies the same token. Before it creates or joins a video session, it asks this middleware through `POST /api/realtime/lobby-access` and `/call-seat`.
- live-video-streaming trusts platform-api's participant tokens and needs nothing new.

What is missing:

- **This repository: a guest principal.** Every gateway decision, and both of platform-api's questions, load the principal from the directory (`getLivePrincipal`). That refuses anyone without a user row, a matching epoch and a grant, so today a guest is refused everywhere.
  - I2.1 mints the guest's realtime token: no tenants, a role with no Cedar file, and a claim naming its one interview.
  - I2.2 loads a guest principal from its invite (not revoked, not expired) instead of from the directory, and adds three things that take that guest and the panel: the `interviews:interview:<id>` lobby family, the call chat for that lobby, and the pad rule. Everything else stays refused, because every other family, namespace and route needs a grant the guest does not hold.
- **The waiting room: nothing exists.** Knocking in realtime-modules is client-side and only for direct calls, and platform-api keeps its admitted list only for those. So the waiting room lives here: the guest's lobby admission and pad seat are refused until the lead admits them. platform-api's existing question to this middleware then enforces it with no new protocol.
- **platform-api: two changes, both in I2.2.**
  - `LOBBY_AUTHORITY_TENANTS` defaults to orgiq, assessment, social and pipelines, so `interviews` must be added.
  - A guest's token is a valid identity on every platform-api route, not only video sessions. platform-api must refuse it everywhere else, keyed on the guest claim. Its own prefix rule passes a guest for every `interviews:` lobby, so this middleware's answer remains the only per-interview gate, and it is asked every time.

I2.1 changes only this repository. I2.2 changes this repository and platform-api. realtime-modules and live-video-streaming need nothing.

### Recordings in the mock world

Today platform-api records every lobby that is not a direct call, by default. The client's request decides, with no rule per lobby family and no question to this middleware. Any participant may play a recording back, and the candidate would be a participant. Share links play without signing in. The mock world has no media server: its only recordings are three fixture rows for Social lobbies, with nothing playable.

So I2.6 is mostly media work:

- **platform-api:** a recording decision for `interviews:` lobbies that asks this middleware whether every consent is in; playback that refuses guests (or asks this middleware); and share links turned off for the family.
- **This repository:** the consents, recording settings that the server sets rather than the client, and the panel-only read.

**What the walk can show:** the consents, the server's decision on whether a call asks to record (tests here and a walk step), and the record page (I5.1) on a seeded stand-in: a finished interview with a recording row and a transcript, panel side only, with the guest refused.

**What must be checked by hand on the social profile:** that a real call records only with consent, that the recording plays for the panel, and that a guest's token cannot list or play it in platform-api.

Rows changed: I2.2 and I2.6 now name platform-api and say how they are judged; I4.2 is judged on this carrier.

## I3.9 answer

Written 17 November 2026 from this repository's code. No price here was looked up on the day: the repository's own figures are cited where they are, and every other price is in "Prices assumed, to verify" with the unit it is charged in. Each model figure shows its arithmetic, so a corrected price can be dropped in.

### What one interview costs

**Prices from this repository.** The live session: $0.05 a minute (`OPENAI_LIVE_USD_PER_MINUTE`, `lib/model-prices-defaults.ts`; the meeting assistant's "about $3 per hour"). Amazon Nova Pro: $0.0008 per 1,000 input tokens and $0.0032 per 1,000 output tokens (`lib/pricing.ts`). Every Nova caller sizes its hold the same way: (system prompt + 800 + the request's own text) characters at four characters a token in, and a fixed number of tokens out.

**The arithmetic, one call each.** A transcript line is taken as 170 characters typical (speech plus its number and speaker) and 620 at the cap (`MAX_LINE_CHARS` 600 plus the label).

- Suggestion (`estimateCoachTokens`): prompt 1,593 + 800, the kit about 1,500, 80 lines, 8 earlier suggestions: about 19,900 characters, 5,000 tokens in, 120 out, **$0.0044**. At the cap (120 lines, 20 earlier, a 3,000-character kit): 23,000 in, 300 out (`COACH_MAX_TOKENS`), **$0.019**.
- Private answer, live or after the call (`estimateAskTokens`; both read the last 120 lines): prompt 1,468 + 800, a 300-character question, 80 lines: 4,000 in, 400 out (`ASK_MAX_TOKENS`), **$0.0045**. At the cap: 19,200 in, **$0.017**.
- Plan draft (`estimatePlanTokens`): prompt 1,137 + 800, a 20-question bank at 300 characters: 2,200 in, 700 out (`PLAN_MAX_TOKENS`), **$0.0040**. A 50-question bank at the 400-character cut: 6,900 in, **$0.0077**.
- Recap attempt (`estimateRecapTokens`): prompt 1,817 + 800, 250 lines for 60 minutes (190 for 45): 11,500 in (9,000), 1,000 out, **$0.012** ($0.010). At the cap (400 lines of 620, 2,000 out): 63,400 in, **$0.057**.

These replace round 5's figures where they differ; round 5's "at most $0.10" for suggestions assumed typical lines, and the cap's worst case is about four times that.

**The table.** Typical is a round that runs to time with an ordinary amount of help; worst is every limit used at its cap. Dollars per interview.

| Part | Unit | Units (product limit) | 60-min technical, typical | worst | 45-min behavioural, typical | worst | Held under |
|---|---|---|---|---|---|---|---|
| Listener (live session, listening only) | minute | the call's ceiling: 60 min, extendable to 180 (`MEETING_ASSISTANT_HARD_MAX_MINUTES`) | 60 min, $3.00 | 180 min, $9.00 | 45 min, $2.25 | 180 min, $9.00 | `listening` (the meeting assistant's hold, tied to the interview by its call) |
| Suggestions | call | 20 an interview | 10, $0.044 | 20, $0.39 | 12, $0.053 | 20, $0.39 | `coach` |
| Private answers, live | call | 15 an interview, the lead | 5, $0.023 | 15, $0.25 | 5, $0.023 | 15, $0.25 | `coach` |
| Private answers, after the call | call | 10 a seat, 3 seats | 3, $0.014 | 30, $0.50 | 6, $0.027 | 30, $0.50 | `coach` |
| Plan draft | call | 3 an interview | 1, $0.004 | 3, $0.023 | 1, $0.004 | 3, $0.023 | `coach` |
| Recap | attempt | 3 an interview | 1, $0.012 | 3, $0.17 | 1, $0.010 | 3, $0.17 | `coach` |
| Speech, Milo asking aloud (I3.5, not built) | character (assumed) | approved questions, repeats, the time | 1,300 chars, $0.021 | 12,800 chars, $0.20 | 1,300 chars, $0.021 | 12,800 chars, $0.20 | `speech` |
| Runs (I4.4, not built) | vCPU-second and GB-second (assumed) | 60 an interview | 25 runs, $0.003 | 60 compiled runs, $0.10 | none | none | `run` |
| **Held against the cap** | | | **$3.12** | **$10.63** | **$2.39** | **$10.53** | |
| Recording and its storage for 90 days | GB-month (assumed) | one recording | about 1 GB, $0.07 | the same, $0.07 | about 0.75 GB, $0.05 | $0.05 | nothing: platform-api's media cost |

Speech: typical is four approved questions of 200 characters, two repeats and two time answers; worst is all 20 suggestions spoken and repeated once, plus 20 fixed answers. Runs: typical is an interpreted run of 3 CPU-seconds in a 15-second, 1 GB session (about $0.0001); worst is a compiled run of 30 seconds on 2 vCPU and 2 GB (about $0.0017). A recording is about 1 GB an hour (assumed: 2.2 Mbit/s), kept three months. Playback adds data transfer per viewing (assumed below).

**What it shows.** The listener is 96% of a typical interview; all of Milo's text work together is under $0.15. The worst case passes the default cap of $10 only because the listener's ceiling is the meeting assistant's (60 minutes, extendable to 180), not the round's. With the cap in force the coach and runs are what get refused first, which is the wrong way round.

**What the cap should be.** Two changes, one decision:

- The interview's listening ceiling becomes the round's minutes plus 15, and extensions stop there (a policy value in `milo-policy.ts`, not a new setting). The worst cases then fall to $5.38 (technical: $3.75 of listening) and $4.53 (behavioural: $3.00).
- The default per-interview cap (`INTERVIEWS_INTERVIEW_CAP_USD`) goes from $10 to **$6** (owner: the default stands at $10 until changed). $6 covers every worst case above with a margin for a model price change, and halves what one interview can spend. With the Transcribe listener below, a typical technical round falls to about $1.61 and the cap could fall again.

### Prices assumed, to verify

Each is a public list price recalled, not read on the day, for us-east-1 on demand.

- Amazon Transcribe streaming: $0.024 per minute of audio streamed, billed per second with a 15-second minimum per stream.
- Amazon Polly neural voices: $16 per million characters (generative voices about $30 per million).
- AgentCore Code Interpreter and AgentCore Runtime: $0.0895 per vCPU-hour of active CPU and $0.00945 per GB-hour of memory, billed per second.
- Amazon S3 Standard: $0.023 per GB-month. Data transfer out for playback: about $0.09 per GB.
- The recording's size: 2.2 Mbit/s, about 1 GB an hour (this is platform-api's choice, not a price).

### A listener on Amazon Transcribe

**What it implements.** `LiveMeetingSession` (`lib/meeting-assistant/session.ts`), as a third kind: `TranscribeListener`, `kind: 'transcribe'`, `acceptsText: false`. It emits `inputTranscript`, `usage`, `expires`, `closed` and `error`, and never `outputTranscript`, `outputAudio`, `toolCall` or the delegation events: it has no voice and no tools. `start` ignores the instructions and the catalogue. `answerToolCall` and `appendContext` answer false. `pendingInputText` returns the newest partial result. `close` ends every stream and resolves once `closed` is emitted.

**One stream per participant.** Today the media server's taps already post each participant's own 16 kHz mono audio, 200 ms at a time, and the audio intake (`audio-intake.ts`) checks the token, the participant's binding and the acknowledgement before the mixer sums everyone into one 24 kHz stream. Transcribe takes 16 kHz PCM as it arrives, so the listener skips the mixer:

- The interface gains one optional method, `appendParticipantAudio(userId, pcm16kMono)`, and a flag, `perSpeaker: true`. The intake routes a chunk there instead of to the mixer when the session has the flag; the mixer path is unchanged for the other two kinds.
- `inputTranscript` gains `speakerId`. When it is set, the line is attributed to that person and the voiced timeline (`attribution.ts`) is not consulted. Overlap stops being a guess: two people talking at once are two lines.
- The listener opens one streaming transcription per bound participant (`StartStreamTranscription`, PCM 16 kHz), keyed by the user id the intake resolved, never by anything the stream says.

What the media stack must hand over is what it hands over today. What is missing: the candidate's tap is bound only through a person binding their own seat (`bindParticipant`), so the guest's seat (I2.2) must bind its participant id the same way; and one stream per seat costs per seat, so a seat's stream is opened when that person has been voiced and closed after 20 seconds of silence, with a one-second ring kept so the first words are not lost (the intake already measures each participant's level against their noise floor).

**Partial and final results.** Transcribe sends partial results while a person speaks and a final one when a segment ends. Only finals become `inputTranscript`, so the stored transcript, the coach, the private answers, the recap and the record page read finals only, exactly as they read lines today. The newest partial is `pendingInputText`, which the voice gate reads; the panel's live transcript (I3.6) shows it greyed under the last line and replaces it when the final arrives. Nothing partial is stored.

**Consent.** Nothing is sent before transcription is accepted, and the check stays where it is: the intake drops an unacknowledged person's chunk before it reaches any session, and the interviews policy's `acknowledgedElsewhere` answers for the candidate from the portal consent (I2.3). A stream is opened only for a person the intake has passed, so a declined candidate never has a stream at all. `inviteRefusal` still refuses the lead when the candidate declined the transcript.

**Language.** One language per interview, set on the opening and defaulting to English (US); the stream is opened with it. Automatic language identification is not used: it costs a second pass, and a wrong guess is worse than a fixed choice. A custom vocabulary per opening (the kit's terms) is a later row.

**Failure and reconnection.** A stream that fails or closes is reopened for that participant with backoff (1, 2, 4, 8 seconds, then every 15). Audio that arrives meanwhile is kept in the one-second ring and the rest is dropped, and the gap is recorded as a marker on the record ("transcription paused for 40 seconds"), never filled in. Throttling and service errors keep codes only (`ProviderErrorInfo`). When every stream has failed for 90 seconds the listener emits `closed`, and the meeting assistant's existing pause, settle and resume path runs unchanged.

**What Milo loses.** The live model can hear a spoken request and answer it. In an interview nothing it says is relayed (decision 9, `relaysLiveSpeech: never`), and the candidate's two requests are answered with held text, never by a model (decision 10). So the requests are found where the meeting assistant's detector already finds spoken commands: in the final transcript lines, by fixed patterns, which is what I3.8 builds. The answer is spoken by I3.5's synthesis. With the Transcribe listener the free-form spoken question to Milo disappears from interviews; nothing in this plan uses it. Work's calls keep the live model.

**How it is chosen.** `session-select.ts` takes the call's policy: a policy may name a listener, and the interviews policy names `transcribe` when the deployment setting `INTERVIEWS_LISTENER` says `transcribe` (default `live`, the session today). The mock world still returns the scripted session first, untouched. A Transcribe listener is made only when its client can be built.

**Money.** Held under `listening`, like the live session, in stream-minutes. The invite holds 10 stream-minutes per seat, and the run meter (`meterInterviewSpend`) tops up in 10-minute steps against the same caps; a refused top-up closes the streams and pauses Milo as a refused hold does today. Settled on the seconds each stream actually ran (the service reports none per stream), floored at the 15-second minimum. Typical, at the assumed price: a technical round's candidate speaks about 30 minutes and the lead 18; with silence tails about 62 stream-minutes, **$1.49** (a behavioural round with a panel member, about **$1.31**). Worst, every stream of four seats open for 75 minutes: **$7.20**, which the cap stops.

**Tests and what only a real call proves.** A scripted Transcribe stand-in (an injected client that replays partials and finals per stream, fails one stream mid-call, and throttles) proves: lines carry the stream's speaker; partials never stored; an unacknowledged person has no stream; reconnection and the gap marker; the 90-second close; holds, top-ups and the settle; the detector finds both fixed requests in finals. Only a real call proves accuracy on accents and technical words, latency from speech to a final line, the cost per real interview, and that a guest's tap binds.

**Size and rows.** About 6 builder days (the session and stand-in 2, the intake's per-speaker route and gating 2, selection, money and the gap marker 1, tests 1). Rows it would add: **I3.11** the Transcribe listener behind the session interface (M), **I3.12** the per-speaker route and the voiced gate in the intake (M), **I3.13** a measured cost per interview from one real call on each listener, written here (S).

**Decision (owner).** Decision 7 accepts the speech-to-speech listener for the first version, and that default stands. Recommended: switch interviews to the Transcribe listener before the first real candidate. It is AWS-native, so a candidate's voice stays in this deployment's provider; attribution comes from the stream rather than timing; it costs about half; and it loses nothing an interview uses.

## I4.6 answer

Written 17 November 2026 as a design only: I4.4 (the queue and the mock executor) is not built, so this is written against "The run interface" as the plan states it. What I4.4 must expose is at the end of the first part.

### AgentCore Code Interpreter: Python, JavaScript and TypeScript

What exists: the capabilities stack deploys a custom Code Interpreter in `SANDBOX` network mode (`infra/lib/agentcore-capabilities-stack.ts`), and the provider (`providers/agentcore.ts`, `executeCode`) starts a session, runs one snippet, collects the result and stops the session. That is the Python-only, synchronous route the audit found. The interviews backend is a second interpreter, `<prefix>_interview_runs`, of its own, so its role and limits are not shared with the agents'.

**A session per run.** Chosen over a session per interview. A fresh session per run leaves nothing of one run's files, processes or memory for the next, so a candidate's earlier program cannot change a later result and a hostile run harms only itself. Billing is for active CPU and memory, so a session left open for an interview costs memory for the hour and buys only start-up time. The cost is start-up per run, which is measured before this ships (below).

**How the request maps.**

- `files`: written with the interpreter's file-writing tool into a fresh working directory; a path with `..`, an absolute path or more than 50 files is refused before the session starts.
- `entrypoint` and `stdin`: run as one command, `<runtime> <entrypoint> < stdin.txt`, with stdin written as a file. Python runs directly. TypeScript is compiled first, and that step is `compiling` with its own 10-second limit.
- Limits: the session timeout is set to `wallMs` plus 5 seconds as a backstop, and the middleware's own timer stops the task at `wallMs` and reports `timed_out`. Memory is limited inside the session by the run wrapper (`prlimit` on address space and process count), so the runtime enforces it rather than the program. Exit by that limit reports `memory_exceeded`.
- `maxOutputBytes`: the middleware counts as it reads, keeps the first `maxOutputBytes` of each stream, and sets `truncated`. Past four times the limit it stops the task as an output flood and reports `failed`.

**Status and output.** `queued` is I4.4's queue. `compiling` is only for TypeScript. `running` starts when the command starts. The end maps: exit 0 to `succeeded`, any other exit to `failed`, the timer to `timed_out`, the memory limit to `memory_exceeded`, a cancel to `cancelled`, and any service error, throttle or refused session to `internal_error`. Output events (`stdout`, `stderr`) are sent as the service makes output available. If it gives output only at the end (to verify), the events arrive in one burst at the end and the contract still holds.

**Cancel.** Stops the task and then the session; the result is `cancelled` unless the run had already ended.

**The runtime version.** The service chooses its language versions; this project cannot pin them. Each run asks the runtime for its version in the same command and writes it on the result. A version that differs from the one this plan names raises an alarm and the run still answers. (owner: accept the service's versions; the alternative is to send all languages to the container runner below, which pins them.)

**No network.** `SANDBOX` mode is documented as having no outside network. What must be verified on a real interpreter: that DNS lookups do not resolve, that AWS endpoints (S3 included) are not reachable from the program, and that the session's role credentials cannot be read. The interviews interpreter's execution role holds nothing at all, not even logs, so a credential that leaked would open nothing.

**Cost.** At the assumed price, an interpreted run of 3 CPU-seconds in a 15-second, 1 GB session is about $0.0001. 60 runs are under $0.01, held under the `run` part, one hold per run (key: the `runId`), settled from the session's seconds.

**What I4.4 must expose.** An `Executor` interface with `start(request, onEvent)` returning the result, and `cancel(runId)`. A backend name and its pinned versions per language. The queue's one-at-a-time per interview and its 60-run count, held outside the executor so every backend gets them. The run row keyed by `runId`, so a repeat returns the stored result and never runs twice. The hold and settle around `start`.

### A container runner with no network: Swift, Java, Go and C++

**Where it runs.** The options that fit a CDK-only, AWS-native deployment:

- **AgentCore Runtime with one image per language, a session per run (chosen).** Each session is its own microVM, which is the isolation a hostile program needs. It is what the microVM runner already chose over self-hosting Firecracker (`docs/microvm-runner-design.md`, section 2), so the stack, the image pipeline and the role pattern exist. It runs in VPC mode in subnets with no route out and a security group with no outbound rule.
- ECS on Fargate, a task per run. Isolation is as good, but a task takes tens of seconds to start (assumed), well past what a person waits for in an interview. Rejected.
- Lambda with container images. Fast, but a warm environment is reused between invocations, so one candidate's leftover files and processes could meet the next run. Forcing a fresh environment per run gives up the speed. Rejected.
- ECS on EC2 with gVisor or Firecracker hosts. This means self-hosting, and the microVM runner already decided against it. Rejected.

**One sandbox per run.** A new session id per run, closed when the run ends. The image runs a small run server (the runtime's invocation contract) that writes the files, compiles, runs and streams back. The program runs as an unprivileged user in a fresh directory with an empty environment, so no credentials are passed to it.

**Compile, then run.** `compiling` has its own limit, 20 seconds (Swift and C++ compile slowly), and its output goes to `compileOutput`. A failed compile ends at `compile_error` and does not count against the run's `wallMs`.

**Limits enforced by the runtime.** Wall time by the run server's timer and the session's own lifetime as a backstop. Memory and the number of processes by cgroup or `prlimit` set before the program starts. No program can raise its own limits. Output is truncated as in the interpreter, by the run server and again by the middleware.

**Images pinned by digest.** One ECR repository, one image per language built in CDK with its version in the tag. The runtime is deployed by digest, and the digest and version are written on every result as `backend` and `runtimeVersion`. A new version is a new digest and a deploy, never a moving tag.

**No credentials or metadata.** The runtime's execution role holds only what pulling the image and writing logs needs. The program's user gets no environment. Before this ships, a run must show it cannot reach the metadata or credential endpoint or any address.

**The queue.** I4.4's queue in the middleware's store stays the queue; the middleware calls the runtime with a streaming response and turns it into the contract's events. No separate queue service while one middleware task runs. A deployment with several tasks claims runs from the same table under the per-interview lock, so one-at-a-time still holds.

**Cold start.** The contract's 10 seconds is the program's wall time, from `running`, not the wait. Start-up shows as `queued`. The microVM runner's boot time has never been measured in AWS (`microvm-boot-seconds`, "Unverified without AWS"), so the target is set here: a run reaches `running` within 5 seconds at the 75th percentile. If it does not, a warm session for each language is kept for at most one run and then discarded. That pays a session's idle memory to save the wait, and never reuses a sandbox.

**Cost.** At the assumed price, a compiled run of 30 seconds on 2 vCPU and 2 GB is about $0.0017; 60 runs are about $0.10, under `run`.

### What both must pass

The executor contract tests I4.4 writes, run unchanged against each backend:

- Each terminal status: `succeeded`, `failed`, `compile_error` (compiled languages), `timed_out`, `memory_exceeded`, `cancelled`, `internal_error` (an injected service failure).
- Truncation: an output past `maxOutputBytes` is cut, flagged, and the run goes on to its own end.
- A repeat of a `runId` returns the first result and starts nothing.
- Cancel while queued, while compiling and while running.
- One run at a time per interview; a second waits as `queued`. The 61st run is refused.
- Hostile programs: a fork bomb ends in `failed` or `memory_exceeded` within the wall time and leaves the next run unaffected; a network attempt (a socket to an outside address, a DNS lookup, the metadata address) fails; a write outside the working directory fails, and a file written inside it is gone in the next run; an output flood is cut and stopped.
- `runtimeVersion` and `backend` on every result.

The mock passes these by script. Only a real backend proves that untrusted code is isolated, which "What the judge cannot see" already says. A real backend is accepted when a person has run the hostile cases against it in a deployed account and written the results here.

### The Docker runner on a developer's machine

Built 17 November 2026 on the owner's decision ("locally you can use anything (Docker)"). It is the container runner above, run by the local Docker for every language, behind the same `Executor`. The deployed path is unchanged and not built.

**Turning it on.** Pull the pinned images once (`docker pull` each image in `middleware/src/lib/interviews/runs/docker-runtimes.ts`: `python:3.12.7-slim-bookworm`, `node:22.11.0-bookworm-slim` for JavaScript and TypeScript, `golang:1.23.3-alpine3.20`, `gcc:14.2.0`, `eclipse-temurin:21.0.5_11-jdk-alpine`, `swift:6.0.2-jammy`), set `INTERVIEWS_RUN_BACKEND=docker` in the middleware's environment and restart it. Without the setting, runs stay on the mock. A process with `NODE_ENV=production` keeps the mock whatever the setting says. If Docker is not installed, not running, or an image is missing, the run ends `internal_error` with one plain sentence (the missing image's sentence names the `docker pull` to run) and its money is given back.

**What the pad tells people (ledger C-3).** The pad's runs read (`GET .../runs`, for the lead and for the candidate) carries `runner: { kind }`: `simulated` for the mock, `real` for docker and agentcore, `unavailable` when no backend is set up. A simulated pad shows "Simulated runner: Run shows example output, it does not execute this code." beside Run; an unavailable one shows "Running code is not set up here." and Run is disabled. The choice itself is listed read-only in the settings description as `INTERVIEWS_RUN_BACKEND` and `INTERVIEWS_CODE_INTERPRETER_ID`. Selection is unchanged: the mock stays the default under the mock providers.

**What it enforces.** Each run is a fresh container named `iv-run-` and 16 hex digits (`docker ps -a --filter name=^iv-run-` finds any left over), started with `--rm`, `--pull never`, Docker's init as PID 1, `--network none`, a read-only root, `--cap-drop ALL`, `no-new-privileges`, user 65534, a process limit (64, or 128 for Go, Java and Swift), memory with no swap, a CPU limit, no log driver and no host mount. The files and the input go in as a tar on the container's stdin into a 128 MB tmpfs at `/work` (the only place a program can write, with a 16 MB `/tmp`). The language picks a row of a fixed table (image, version, script); the script never contains anything a person typed, and the entrypoint, a plain relative name, is passed as its own argument. Only `middleware/src/lib/interviews/runs/docker-process.ts` can start a process, and only `docker` without a shell (the I4.4 judge checks this). The compile step has its own limit (20 seconds, 30 for Go, 25 for Swift, counted from the container starting), the program has `wallMs`, and either timer removes the container by name; inside the container the compile and the program also run under `timeout -s KILL 120`, so nothing outlives two minutes if the middleware dies mid-run. Output past `maxOutputBytes` is cut and flagged; past four times that, the run is stopped as a flood and ends `failed`.

**Where it differs from the contract's words.** A compiled language's container gets the compiler's memory floor (512 MB, 1 GB for Swift) when the run's limit is lower, so `memory_exceeded` comes at that floor. An exit of 137 that the runner did not cause is read as the memory limit. There is no peak memory figure (`peakMemoryMb` is null). A Node fork bomb wedges at the process limit rather than failing, so it ends `timed_out` at the wall time; Python and C++ fork bombs end `failed`.

**Results, 17 November, colima on an Apple-silicon Mac.** `REAL_DOCKER_RUNS=1` runs `docker-executor.real.test.ts`: the executor contract in all seven languages (each status, truncation, cancel while compiling and running, the queue, the 61st run refused) and the hostile programs in Python, JavaScript and C++: a fork bomb, a socket to 1.1.1.1, a DNS lookup, the metadata address, writes to `/etc`, `/usr`, `/` and `/home`, a file left for the next run, and an output flood. 79 passed; nothing of the runner's was left behind. A hello-world takes about 0.2 seconds in Python, JavaScript and TypeScript, 0.4 in C++, Java and Swift, and about 2.6 in Go, which compiles its standard library into an empty cache on every run. This proves the runner on one machine; it does not accept the deployed backends, which still need the hostile runs in a deployed account.

### Order and size

**Which backend first (owner).** The default and the recommendation: AgentCore Code Interpreter first, because the stack, the role pattern and the provider call exist, and Python is the most common interview language. The runner follows, for the four compiled languages. About 3 builder days for the interpreter (its own interpreter in the stack 0.5, the executor 1.5, contract tests and a hostile run by hand 1) and about 8 for the runner (four images and their pipeline 3, the run server 2, the stack in VPC mode 1, the executor 1, measured cold start and hostile runs 1).

**What the owner provides.** AgentCore Code Interpreter and Runtime available in the account and region, with a session quota for at least the expected concurrent interviews. An ECR repository. Two subnets with no route out for the runner. Consent to run the hostile tests in that account.

**Rows a build would add.** **I4.7** the AgentCore Code Interpreter executor for Python, JavaScript and TypeScript (M). **I4.8** the language images and the run server, pinned by digest (L). **I4.9** the container runner executor on AgentCore Runtime in VPC mode (M). **I4.10** the hostile-program runs against both real backends, by hand, written here (S).

### I4.7 built; the interpreter half of I4.10 (2026-11-17)

`middleware/src/lib/interviews/runs/agentcore-executor.ts` runs Python 3.12, JavaScript (Node.js 24) and TypeScript (tsx on Node.js 24) on AgentCore Code Interpreter, one session per run, and answers the compiled languages with `internal_error` and a plain message. `select.ts` picks it when `INTERVIEWS_CODE_INTERPRETER_ID` is set. A cluster without one answers "Running code is not set up in this deployment." and never falls back to the mock. With `-c interviews=true` the middleware gets `INTERVIEWS_CODE_INTERPRETER_ID=aws.codeinterpreter.v1`, AWS's built-in interpreter, and may start, invoke and stop sessions on it only. `interviewsSettings` cannot set the backend or the id.

Run against the real service in the lab account (us-east-1), on the built-in `aws.codeinterpreter.v1` (`INTERVIEWS_CI_LIVE=1 npx jest src/lib/interviews/runs/`): the whole contract passes for all three languages, with every status, truncation, a repeated `runId`, the queue, cancel and the 61st run. These hostile cases also pass:

- A fork bomb ends within the wall time, and the next run is unaffected. `ulimit -u` is 256: tsx's esbuild cannot start under 64.
- DNS, a socket to 1.1.1.1 and metadata credentials are all closed.
- A file written in one run is gone in the next.
- An output flood is cut.

Found on the way: V8 aborts on a full heap, but the process then wrote a core file until the wall time, so the run read `timed_out`. The wrapper now sets `ulimit -c 0`, and the out-of-memory message is checked before the exit code.

Why the built-in and not a tenant interpreter: a custom `orgiq_interview_runs` (SANDBOX, an execution role with no permissions) was deployed and run through the same cases. Everything passed except the metadata check. Code inside it read the execution role's temporary credentials. Candidate output comes back to the candidate, so the custom interpreter was dropped.

Not yet done:

- A write outside the working directory is not refused. It lands in a session that is stopped after the run.
- The runner half of I4.10 (I4.8, I4.9).

## Ledger

Sizes: S is under a day of builder time, M one to two, L more. Every row merges on its own after the full verification chain. "Judged by" is what the judge script checks; a row is done when the judge says so, never when this table is edited. The journey `journey:interviews` starts with I1.1 and gains a step with each row that names a walk step; it is not written at the end. Rows that change another repository say so: "library" is `ui-components`, "realtime" is `realtime-modules`, "media" is `platform-api`. Rows marked "install" need a package the owner installs first.

### Phase 0: the tenant exists

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I0.1 | The judge, `scripts/validate-interviews.sh`, with `--quick` and `--phase`, phases nesting | it runs and prints every failing row | | S |
| I0.2 | Registration: the manifest entry and regenerated files, Cedar files per role, actions, role rank and presentation, the mount, channel families, notification labels, the voice tenant list and inventory, flags, nav, the context picker, tenant colours, route inventory, wire snapshots, the demo logins | `check-tenant-manifest.mjs` passes; the judge greps each point | I0.1 | L |
| I0.3 | The model: `schema/interviews_schema.sql`, the in-memory store and the SQL store behaving the same | store tests in both | I0.2 | M |
| I0.4 | The cast and the seed story in the mock world | mock floor and parity checks; the judge counts rows | I0.3 | M |
| I0.5 | Read routes and the permission matrix: each role sees what decision 2 says and nothing else | `authz-matrix` rows for the three roles | I0.3 | M |
| I0.6 | Spend source `interviews` and how an opening carries a cap (holds are keyed to an initiative today) | spend tests; a refused hold reads plainly | I0.3 | M |
| I0.7 | Spike: how the code pad is carried and walked without the social profile; how a guest gets a seat through the token bridge and the media stack. Ends in a short written answer and the rows it changes | the answer is in this document; a two-context proof of shared text runs in the chain | I0.2 | M |

### Phase 1: the desk (no call yet)

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I1.1 | Candidates table | walk step; DOM audit route | I0.5 | S |
| I1.2 | Candidate profile with the stage tracker and the rounds list | walk step | I1.1 | M |
| I1.3 | Openings and the kit editor | walk step; kit validation tests | I0.5 | M |
| I1.4 | Assign a round; the bell; My interviews; Accept or Decline with a reason | walk steps as recruiter then interviewer | I1.2 | M |
| I1.5 | A date-and-time field in the library; the time on an interview; Upcoming | library tests; walk step | I1.4 | M |
| I1.6 | Résumé upload and a PDF viewer in the library (library; install) | library tests; walk step | I1.2 | M |
| I1.7 | Prepare page: résumé, kit, picking questions | walk step | I1.4, I1.6 | M |
| I1.8 | Behavioural rounds: a kit of behavioural questions and competencies, a round with no code pad | kit tests; walk leg on a behavioural round | I1.3 | S |

### Phase 2: the candidate's door

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I2.1 | Invite token and the guest identity (decision 3); the token leaves the address after first load. Who may make the link: the recruiter (and the admin) for any round from Upcoming, and the round's lead for their own round from the room's call bar; revoking stays the recruiter's | tests: expiry, one interview only, reuse, revocation | I1.4 | M |
| I2.2 | Lobby family `interviews:interview:<id>`, admission for panel and guest, a guest seat through the token bridge, the channel guard refusing a guest everywhere else (realtime, media) | gateway authority tests starting from a guest, the pad proof among them (a guest of another interview, and one not yet admitted, refused); platform-api tests: a guest token refused outside its video session | I2.1, I0.7; media is platform-api (the tenant list, guest tokens); realtime-modules needs nothing (I0.7 answer) | L |
| I2.3 | Portal: landing, the notice and three consents, device check, waiting room, admitted by the interviewer | walk with a second browser context as the candidate | I2.2 | L |
| I2.4 | The interview room for both sides (decision 21: the call fills the window, one far-right pane: Milo's context, or the pad in a technical round); the candidate's layout has no shell | walk step; screenshots at 1440 and 1280 | I2.3 | M |
| I2.5 | Declined consent: what the interview runs without, what the recruiter is told, nothing shown against the candidate | tests per combination; walk step | I2.3 | M |
| I2.6 | Recording only with consent (a rule in the media stack for this lobby family) and panel-only playback (media) | tests in the media stack (the family's decision waits for consent; a guest token cannot list or play; no share links) and here; the record page on the seeded stand-in, panel side only; one real recording checked by hand on the social profile | I2.3 | M |
| I2.7 | Panel seats: up to two more panel members in the call; only the lead gets Milo's prompts | admission tests; walk step with a third context | I2.4 | S |

### Phase 3: Milo in the interview

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I3.1 | A policy seam in the meeting assistant: who may invite, who reads, who pays, which tools, per lobby family. Work's behaviour unchanged. Starts only after the fourth sweep's repairs to the same files are merged | every existing meeting-assistant test, the walk and the scenario suite pass untouched | | L |
| I3.2 | The interviews policy: the lead invites; portal consent is the candidate's acknowledgement; panel-only reads; no tools and no data for the candidate; no bell and no Meetings list for a guest | policy tests; a guest reading the record gets nothing | I3.1, I2.3 | L |
| I3.3 | The coach on Bedrock with a scripted stand-in: suggestions from transcript, kit, résumé and pad; the rate limit; the suggestion log | tests on fixed transcripts; the request body pinned as text; a malformed answer dropped | I3.2 | L |
| I3.4 | The footer prompt: I'll ask it, Have Milo ask, Skip | walk step; log rows | I3.3 | M |
| I3.5 | Milo asks aloud: synthesised speech over the voice relay under the `approved` reason; the same words in chat; nothing from the live model relayed in an interview (install) | gate tests; a scenario where the live model speaks and nothing is heard | I3.4 | L |
| I3.6 | "Milo for you": competencies covered so far, a time check, private questions typed to the coach | walk step; the candidate's page shows none of it | I3.3 | M |
| I3.7 | The live transcript, panel side only | walk step from both sides | I3.2 | S |
| I3.8 | The candidate's two fixed requests and the one fixed refusal (decision 10) | detector tests; a request for a hint gets the fixed sentence and no model is called | I3.5 | S |
| I3.9 | What an interview costs end to end (listener, coach, speech, runs), written here; and the design of a listener on Amazon Transcribe behind the session interface | the figures and the design are in this document | I3.3 | S |
| I3.10 | The coach drafts a question plan on the Prepare page from the kit and the résumé, advisory, logged like a suggestion | tests on fixed inputs; walk step | I3.3, I1.7 | S |
| I3.11 | Milo's interview tools: one server registry (time left, repeat, introduce, test cases, imports, a helper), two triggers (exact phrase, live function call), the lead's switch for the candidate | per-tool tests (allowed, refused by permission, refused by checks, runs once); isolation and inventory tests; walk I3.11 on the scripted session | I3.8, I4.2 | M |

### Phase 4: the code pad and runs

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I4.1 | Library: a collaborative code editor (decision 11) (library; install) | library tests: two clients converge, carets, language switch | | L |
| I4.2 | The pad in the room: its channel and grants, language choice, inserting a question (by the interviewer, and by "Have Milo ask") | walk with two contexts typing on the gateway's pad (I0.7 answer); `pad-proof.test.ts` still passes, with the candidate's seat added | I4.1, I2.4, I0.7 | M |
| I4.3 | The pad log: timed edits per person, pastes, snapshots | tests; a paste by the candidate shows as an event on the panel side | I4.2 | M |
| I4.4 | The run interface, the queue, the mock executor, the output stream, the output pane, limits and cancel | executor contract tests any backend must pass; walk step where both people see one run | I4.2 | L |
| I4.5 | The coach reads the pad and the last run | tests on fixed inputs | I4.4, I3.3 | S |
| I4.6 | Design only: the real backends behind the contract (AgentCore; a container runner with no network) | a design section and the contract tests named as the bar | I4.4 | S |

### Phase 5: after the call

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I5.1 | The interview record page: recording, transcript, code playback, markers | walk step on a seeded finished interview (recording stand-in) and, for transcript, code and markers, on the walked one | I4.3, I2.6 | L |
| I5.2 | The recap writer: evidence per competency with sources, what was not covered, no score | tests: every claim has a source; a rating or a recommendation in the output is rejected | I3.3 | M |
| I5.3 | A rating input in the library; the scorecard: rate, recap, go or no-go, submit; versions; others hidden until yours is in | library tests; walk steps; permission tests | I5.2 | L |
| I5.4 | Recruiter review and the debrief page | walk step | I5.3 | M |
| I5.5 | The hiring manager's recap and the stage decision; the stage moves | walk step as hiring manager | I5.4 | M |
| I5.6 | Bells: assigned, starting soon, scorecard due, submitted, decided | notification tests; no content of the interview in a bell | I5.3 | S |

### Phase 6: records and rules

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| I6.1 | Consent records and notice versions on the profile's activity | tests; walk step | I2.3 | S |
| I6.2 | Export: what Milo showed and said for an interview, and the notices given | export tests on the seeded interviews | I3.4 | M |
| I6.3 | Retention sweeps and deletion on request with a deletion log | sweep tests; a deleted candidate's media is gone and the log remains | I5.1 | M |
| I6.4 | Settings per deployment: retention, notice lead time, which consents are required | config tests | I6.3 | S |

### Phase E: evidence

| # | Item | Judged by | Needs | Size |
|---|---|---|---|---|
| E1 | The whole journey in one pass, technical then behavioural: recruiter assigns, interviewer accepts and prepares, candidate consents and joins, a suggestion is approved and asked, code is typed and run, scorecard, debrief, decision | every step green, in the verification chain | all | M |
| E2 | Isolation walks: a guest and each role try every other tenant and every other interview | all refused | I2.2, I0.5 | M |
| E3 | The DOM audit and the type-scale sweep over every new page, at 1440 and 1280 | no new failures | all pages | M |
| E4 | A read-only audit sweep of the experience, as done for Milo, and its repairs | findings closed or decided | E1 | M |

### Order and what can be shown when

Phases 0 and 1 give a desk that can be demonstrated without a call. I4.1 depends on nothing but its install and can start on the first day beside phase 0; I3.1 can start as soon as the fourth sweep's repairs are merged. I0.7 comes before anything in phase 2 or the pad. Phase 2 gives a call with a candidate in it. Phases 3 and 4 can run side by side after it. Phase 5 closes the loop. Fifty-two rows; eleven of them large.

## What the judge cannot see

- Whether the coach's suggestions are any good on a real interview. The scripted stand-in proves the plumbing; quality needs real calls and people's opinions.
- The wording of the candidate notice. The product stores what was shown.
- Real execution. The mock proves the contract; isolation of untrusted code is proven only against a real backend, which is not in this plan.
- Speech quality and the gap between an approval and Milo speaking. That the live provider says an approved line word for word was measured once by hand on 17 November (the first live run) and by the paid harness scenario `14-approved-speech`; the judge runs only its free form.
- A candidate on a poor connection or a phone.

## Audit (16 November 2026)

The plan was checked against the code and the installed packages on the day it was written. What held: the tenant list and the manifest, the taken role id, the textarea editor, the Python-only synchronous run route, and Milo's ties to Work. What was wrong or missing, now corrected above:

- "Mock first" was claimed for everything, but shared editing and recordings do not exist in the plain mock world. Decision 19 and rows I0.7, I2.6, I4.2 and I5.1 now say how each is proven.
- The new packages are not installed and installs are not done unattended. Rows that need one are marked.
- Work in other repositories was hidden inside local rows. Rows now name the repository.
- The live session would be paid for as a listener only, and no interview was priced. Decision 7 and row I3.9.
- Decisions 9 and 10 contradicted each other: nothing from the model is relayed, yet the candidate could ask open questions. The candidate's requests are now fixed and answered with stored text.
- The three consents were not independent, declining could not be hidden from the interviewer, and panel members were not asked. Decision 5.
- A guest's reach omitted runs, and the invite token stayed in the address. Decision 3.
- The journey was written at the end although rows were judged by its steps. It now grows row by row.
- No rows for behavioural rounds, panel seats, the coach's prepare-page plan, or Milo inserting a coding question. Rows I1.8, I2.7, I3.10 and I4.2.
- "A hint is impossible" overclaimed. Reworded.
- A deletion request against four-year records was not reconciled. Decision 17.
- The refactor of Milo would have collided with repairs in progress. Row I3.1.
- Two sizes were optimistic (I0.2, I0.6).

Still unverified: speech pricing, and every size in the ledger.

## System design on the shared whiteboard (18 November 2026)

Steps 1 and 2 of the whiteboard plan: a system design round is drawn on a shared Excalidraw board instead of the code pad.

- A kit round has `surface: 'pad' | 'board'`. Only a technical round has one; a behavioural round on the board is refused. A kit
  saved before this has no surface and its technical rounds read as the pad (`kit.ts roundSurface`). Switching an in-use round's
  surface is allowed: nothing stored depends on it, and the record shows whatever the interview kept.
- A technical question may carry one starting board (`board: { name, elements }`, at most 400 live elements and 256 KB). The kit
  checks its shape and size only. The seeded backend kit's System design round is a board round; the ledger question carries the
  Blueprint board (seven labelled frames, three to a row, Clarifying questions first, each with starter stickies) and a new URL
  shortener question carries the Prompt only board (one prompt card above the seven frames, empty). Both are built in code
  (`lib/interviews/board/templates.ts`).
- The board is one Yjs document per interview, `doc:ivboard:<interviewId>`, on the same `collabDocs` feature as the pad (an
  interview id is at most 38 characters here, so the channel stays under the library's 50). Its seats are the pad's exactly: the
  lead and panel of that technical interview while the call can run, and the admitted candidate of that interview. Everyone
  else, other interviews, other tenants and Milo are refused (Milo's board tools are step 4). Proved on real sockets in
  `board/__tests__/board-proof.test.ts`.
- The room's pane shows the board where the pad would be, under a tab named Board, for the lead, the panel and the candidate,
  with the library's `CollaborativeExcalidraw` in hosted mode and named pointers through the provider's awareness.
- The lead's "Start from a board" menu adds a chosen question's starting board as one write. It never clears anything, and a
  second pick of the same board adds nothing. Preparing the round does not insert it on its own: the lead picks when to show it,
  as with the pad's "Insert a question".
- Checkpoints: the lead's room posts the board's live elements every minute when they changed, after an insert and when the
  room closes (`POST /interviews/:id/board/snapshots`, lead or panel, live only). A repeat of the last one is not stored, and an
  interview keeps at most 200. Memory and SQL stores (`interview_board_snapshots`, row-level rule added), erased with the
  interview's media by the retention sweep (`board-snapshots`). The read (`GET .../board/snapshots`) has the pad log's viewers.
- The canvas opens zoomed to its content, on both sides of the room, on the record page and in the kit editor, and once more
  when an empty board first gets a starting board, until the person presses or scrolls it (`useBoardFit`). The library's canvas
  has no fit option, so the board sends Excalidraw its own Zoom to fit, with the toolbars' class lifted for that one keystroke
  (Excalidraw 0.18 measures its toolbar in window coordinates, which squeezed the fit of a canvas lower on the page). The
  `fitOnOpen` option is queued for the library (`docs/ui-components-queue.md`).
- The record page of a board round shows the whiteboard where the code would be: the final board and up to four earlier
  checkpoints spread over the round, chosen from one compact control, each read-only in the same canvas and zoomed to fit.
  Choosing one moves the page's clock (transcript and recording) to its time. The record view carries the round's surface. The
  mock world seeds Ingrid's finished system design round (the ledger question) with four checkpoints of the Blueprint as her
  notes filled it; Mateo's finished round is his technical screen on the pad.
- The kit editor sets each technical round to the code pad or the whiteboard ("Works on"), and a question for a whiteboard
  round can add, name, draw and remove its starting board in the room's own canvas, and list its clarifying questions.
- Clarifying questions (step 2b): a technical question may carry up to five (`clarifying`), what a strong candidate asks before
  drawing; the seeded ledger and shortener questions carry four each. When a whiteboard round is four to fifteen minutes in and
  no candidate line asked one (two shared words with one of them, or a question with one such word or a word about users,
  scale, latency, consistency and the like), the coach shows the lead one of them as an ordinary suggestion, once per
  interview. It is a rule (`coach/clarifying.ts`), logged under `rules:clarifying`: no model call and no hold. It does not
  wait for the 90-second gap or a new line, since silence is the point.
- Follow (decided 2026-11-19): in a board round the lead's canvas follows the candidate from the start, so what the candidate
  draws, and their pointer named "Candidate", is in the lead's view wherever the lead left the board. It is the library's
  `followUserId` (the canvas mirrors the candidate's published scroll and zoom; pointers and cameras already travel in the
  board's awareness, at most 20 a second). The lead's own press, wheel or key inside the canvas pauses it (a pointer move
  does not), so the lead can still draw; the row's "Following Mateo" / "Follow Mateo" button stops or resumes it. The panel
  has the same button, off at first; the candidate follows nobody and has no button but sees the lead's named pointer. The
  fit-on-open holds while following. A mirror shows the candidate's top-left on a smaller canvas, so each canvas publishes
  its size beside its camera and a `contain` follow is queued for the library (`docs/ui-components-queue.md`). The "added to
  the board" notice clears itself after 4 s.

- Architecture kit (19 November 2026), a third starting board, and the one "Design Twitter" (`q-be-twitter`) opens on: the
  prompt card across the top; a Notes frame on the left with headed placeholders the candidate fills while talking (Clarifying
  questions, Functional, Non-functional, Components with one line each on what and why, Deep dive); a Components frame with a
  palette of twelve yellow, hand-drawn shapes, each one group with its label (Web client, Mobile client, CDN, Load balancer, App
  servers, Auth, Cache, Message queue, Workers, Database primary and replica, and an arrow carrying Excalidraw's own label), so
  a click selects the whole component and Alt-drag or Cmd/Ctrl+D copies it; and a large empty Design frame for the diagram. The
  shapes are our own, drawn from the board's primitives per component (`ARCHITECTURE_COMPONENTS`, `architectureBoard(prompt,
  { components })` so another question can pick a subset). 83 elements, about 45 KB, 1280 x 960 so a room pane fits it at half
  scale with legible labels. The kit editor's "Add a starting board" now offers Empty, Blueprint, Prompt only and Architecture
  kit; the server builds the template around the question's title (`GET /board-templates`, recruiters). Known: when the room
  fits the board, the prompt card sits under Excalidraw's tool island (the fit, not the template).
- System design master template (19 November 2026), the owner's format for a board round, three parts left to right.
  A, the prompt: the title, two or three short paragraphs, a "Note:" scoping something out, and "Requirements / User
  stories" as "<Actor> can:" lists, then "Maybe:" stretch stories. B, "Your design" under a rule: High-level design (room for
  the diagram, the Architecture kit's palette as an optional strip), then in a column beside it Purpose(s) of each service,
  API signatures, Data model and "Please answer the following questions" (numbered, the last may be the enhancement that
  changes the diagram), each with a grey hint line. C, the provided design: the interviewer's reference diagram (services
  as boxes, stores as circles, labelled arrows), the services' purposes, API signatures, the data model and the answers.
  A and B are the question's starting board (`masterBoard`, offered as "Master template" by `GET /board-templates`); C is
  its own board in the kit question. Plain text in Excalidraw's normal font at four sizes. "Design Twitter" is seeded in this
  format with our own wording (`mock/interviews-design-twitter.ts`): 92 elements on the board, 55 in the provided design.
- The answer key rule. A board question may carry `providedDesign` (a board, its own 192 KB cap), `designQuestions` (up to
  6, each with the interviewer's answer, the last may be the enhancement) and `redFlags` (up to 12, grouped
  over-engineering, responsibility, naming or other). They are the lead's and the panel's only: the room view gives them to
  its seats; nothing the candidate can reach carries them. Every candidate-side reader takes a question through
  `candidateQuestion` (lib/interviews/answer-key.ts), which copies only the fields it names, so a field added later stays
  off the candidate's side until added there on purpose; Milo's tools read questions through it, and only `board` is ever
  inserted into the shared board from a question. The guest sweep (routes/__tests__/interviews-invite-sweep.test.ts) runs
  a live Design Twitter round: the admitted guest and another interview's guest walk every GET route and Milo's request and
  meet no answer, red flag or provided-design id, while the lead's room has them. The provided design goes on the shared
  board only when the lead reveals it (`POST /interviews/:id/board/reveal`: the lead, the live round, a chosen question
  with one), logged as a server-only `reveal` event in the interview's pad log; after that it is part of the board and
  its checkpoints. Red flags are for the lead's scorecard as an unchecked checklist, never auto-scored.
- ~~Open (master template): the room pane's "Provided design" tab and the lead's "Reveal to the candidate" button (the
  route is in), the reveal marker on the record's playback, the scorecard's "Red flags seen" checklist, and the kit
  editor's canvas and forms for the answer key.~~ (closed: `ProvidedDesignTab.tsx`, the reveal marker in `interviewsPlayback.ts`, the scorecard's red flags and `AnswerKeyEditor.tsx` exist)
- Open: Milo's board tools (step 4); the coach does not yet track which frames were covered (step 3).

## Call chat unread (19 November 2026)

While a call's chat (or Milo) is not the thing on screen, a new message from someone else puts an unread bubble on its tab; opening the tab clears it. One implementation for every tenant's call surface:

- **Read position (backend):** per person, per call, per tab (`chat`, `milo`), "read up to the message at time T". The `chat` position is the library read receipt on the call chat's channel (the cursor the gateway's `read` frame moves and Social's conversations count from); `milo` sits in the same store. Routes: `GET/PUT /api/calls/:callId/chat/reads` for members, and the candidate's twin `GET/PUT /api/interview-invite/calls/:callId/chat/reads` (their own interview's live call, admitted, seated). Authority is the call chat's own; a position only moves forward (middleware `lib/call-chat-reads.ts`).
- **Count (portal):** `hooks/useCallChatUnread.ts` counts others' messages after my position; my own never count, nor a history replay at or before it, nor anything before my position has loaded. A tab on screen in a visible window marks what it shows read (debounced write).
- **Where:** the interview room's Chat and Milo tabs (Milo's lines in the call chat count on Milo, people's on Chat); the candidate's Chat tab in a technical round (a behavioural round's pane is the chat alone: no tab, no bubble); the footer's Message in every tenant (Work's and Social's huddle chat has no tabs, it sits behind Message); Social's hangout Conversation button and tab. Work has no separate Milo panel: Milo's lines are in the huddle chat and count on Message.

## Not in this plan

Email and calendar invites, availability, take-home assignments, a question marketplace, importing from an applicant tracking system, offers, candidates signing in to see their own status, and any scoring by a model.
