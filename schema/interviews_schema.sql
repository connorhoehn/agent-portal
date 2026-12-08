-- The `interviews` tenant's model (docs/interviews-tenant-plan.md, "The model"; row I0.3).
--
-- DDL only, the assessment pattern: the seed story lives in the registered
-- fixtures (middleware/src/mock/interviews.ts) and the shape table
-- (middleware/src/mock/core/parity/shape-entities.ts) holds those fixtures to
-- the columns, NOT NULLs and CHECK vocabularies below. Every statement is
-- IF NOT EXISTS, so a re-run is a no-op. NOT yet applied to Aurora: with
-- INTERVIEWS_ENABLED unset a cluster leaves the tenant off.
--
-- Phase 0 holds openings (with their kit), candidates, applications,
-- interviews and scorecards. Consents, the suggestion log, the pad log, runs
-- and the deletion log are later rows (I2.3, I3.3, I4.3, I4.4, I6.3) and add
-- their own tables; the columns that will point at them are here already
-- (interviews.call_id, a scorecard's version
-- and changed_after_recap).
--
-- Candidates are records, never users (decision 3): no app_users row, no
-- grant. Every user id below is an app_users id (the recruiter, the hiring
-- manager, the interviewers); the tables carry no tenant column because all
-- of them belong to the interviews tenant (row_level_security.sql lists them).
-- The middleware's statements are middleware/src/lib/interviews/store-sql.ts.

-- ── openings ────────────────────────────────────────────────────────────────
-- The kit is one JSONB document: { rounds: [{ id, name, type, minutes,
-- competencyIds? }],
-- competencies: [{ id, name, lookFor, anchors: { "1".."4" } }], questions:
-- [{ id, prompt, followUps: [text], competencyId, roundType, starter?:
-- { <language>: code } }] }, each list in the order shown. A round's
-- competencyIds (what it assesses) is absent on kits saved before rounds named
-- theirs: such a round assesses every competency (kit.ts competenciesOfRound),
-- so no backfill is needed. It is replaced as
-- a whole by the kit editor (row I1.3), checked first by
-- middleware/src/lib/interviews/kit.ts, and read as a whole by every
-- interview of the opening. `revision` is bumped by every write; a write
-- names the revision it was made against (compare-and-set), so two editors
-- never overwrite each other unseen.
CREATE TABLE IF NOT EXISTS interview_openings (
  id                 TEXT PRIMARY KEY,
  title              TEXT NOT NULL,
  level              TEXT NOT NULL,
  team               TEXT NOT NULL,
  location           TEXT NOT NULL,
  hiring_manager_id  TEXT REFERENCES app_users(id),
  recruiter_id       TEXT NOT NULL REFERENCES app_users(id),
  state              TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'paused', 'closed')),
  opened_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kit                JSONB NOT NULL DEFAULT '{"rounds": [], "competencies": [], "questions": []}'::jsonb,
  -- The opening's spending cap across all its interviews, in US dollars (row I0.6). NULL: none set, nothing spends.
  budget_cap_usd     NUMERIC(10, 2),
  revision           INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  -- The cap per interview, in US dollars (row I0.6). NULL: the deployment's default.
  interview_cap_usd  NUMERIC(10, 2),
  -- Where the kit came from (ledger C-18): { openingId, title, at } when the opening was created from another
  -- opening's kit; NULL when it started empty. Written once, on creation, and kept through later edits of the kit.
  kit_copied_from    JSONB
);
CREATE INDEX IF NOT EXISTS interview_openings_hiring_manager_idx ON interview_openings (hiring_manager_id);
-- A table created by the first copy of this file has no revision: added here so a re-apply brings it level with a fresh load.
ALTER TABLE interview_openings ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
ALTER TABLE interview_openings ADD COLUMN IF NOT EXISTS interview_cap_usd NUMERIC(10, 2);
ALTER TABLE interview_openings ADD COLUMN IF NOT EXISTS kit_copied_from JSONB;

-- ── candidates ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS interview_candidates (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  email              TEXT NOT NULL,
  headline           TEXT NOT NULL DEFAULT '',
  location           TEXT NOT NULL DEFAULT '',
  source             TEXT NOT NULL DEFAULT '',
  -- The uploaded résumé (row I1.6).
  resume_file_id     TEXT,
  notes              TEXT NOT NULL DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The recruiter's last edit of the name, email, headline or location (gap audit 2026-11-20 §6); NULL until then.
  updated_at         TIMESTAMPTZ,
  -- Who last changed `notes` and when (ledger C-37), edited in place on the profile; NULL until the first change.
  notes_updated_by   TEXT,
  notes_updated_at   TIMESTAMPTZ
);
ALTER TABLE interview_candidates ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE interview_candidates ADD COLUMN IF NOT EXISTS notes_updated_by TEXT;
ALTER TABLE interview_candidates ADD COLUMN IF NOT EXISTS notes_updated_at TIMESTAMPTZ;

-- ── résumés ─────────────────────────────────────────────────────────────────
-- A candidate's current résumé (row I1.6): one row per candidate, a new upload replaces it. The bytes are
-- not here: they are in the private bucket named by INTERVIEWS_RESUME_BUCKET under `storage_key`, which is
-- made from two ids and never from `file_name`. `interview_candidates.resume_file_id` points at `id`.
CREATE TABLE IF NOT EXISTS interview_resumes (
  id                 TEXT PRIMARY KEY,
  candidate_id       TEXT NOT NULL UNIQUE REFERENCES interview_candidates(id),
  file_name          TEXT NOT NULL,
  size_bytes         INTEGER NOT NULL CHECK (size_bytes > 0),
  content_type       TEXT NOT NULL DEFAULT 'application/pdf' CHECK (content_type = 'application/pdf'),
  sha256             TEXT NOT NULL,
  uploaded_by        TEXT NOT NULL,
  uploaded_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  storage_key        TEXT NOT NULL
);

-- ── applications ────────────────────────────────────────────────────────────
-- One candidate on one opening. `history` is the stage decisions in order:
-- [{ stage, at, by, reason }], the last one being `stage`.
CREATE TABLE IF NOT EXISTS interview_applications (
  id                 TEXT PRIMARY KEY,
  candidate_id       TEXT NOT NULL REFERENCES interview_candidates(id),
  opening_id         TEXT NOT NULL REFERENCES interview_openings(id),
  stage              TEXT NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied', 'screening', 'interviewing', 'debrief', 'offer',
                       'hired', 'on-hold', 'rejected', 'withdrawn')),
  applied_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  history            JSONB NOT NULL DEFAULT '[]'::jsonb,
  UNIQUE (candidate_id, opening_id)
);
CREATE INDEX IF NOT EXISTS interview_applications_opening_idx ON interview_applications (opening_id);
-- One person once per opening (hardening H5): the route checks the address before it adds, but two adds at once both
-- passed that check. `email_key` is the candidate's address trimmed and lower-cased, written with the application by the
-- add, so the rule holds across the two tables; a deletion request clears it with the address, so the person can apply
-- again. Rows written before the column existed hold NULL and are not held to the rule.
ALTER TABLE interview_applications ADD COLUMN IF NOT EXISTS email_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS interview_applications_opening_email_key ON interview_applications (opening_id, email_key)
  WHERE email_key IS NOT NULL;

-- ── interviews ──────────────────────────────────────────────────────────────
-- One round of one application. `state` follows the plan's model:
-- assigned → accepted → ready → live → ended → scored → reviewed, or declined /
-- cancelled. `ready` is accepted with a time set and questions chosen.
CREATE TABLE IF NOT EXISTS interviews (
  id                 TEXT PRIMARY KEY,
  application_id     TEXT NOT NULL REFERENCES interview_applications(id),
  round_id           TEXT NOT NULL,
  type               TEXT NOT NULL CHECK (type IN ('technical', 'behavioural')),
  lead_id            TEXT NOT NULL REFERENCES app_users(id),
  -- Up to two more panel members (decision 20).
  panel_ids          TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(panel_ids) <= 2),
  scheduled_at       TIMESTAMPTZ,
  minutes            INTEGER NOT NULL CHECK (minutes > 0),
  state              TEXT NOT NULL DEFAULT 'assigned' CHECK (state IN ('assigned', 'accepted', 'ready', 'live', 'ended',
                       'scored', 'reviewed', 'declined', 'cancelled')),
  question_ids       TEXT[] NOT NULL DEFAULT '{}',
  assigned_by        TEXT NOT NULL REFERENCES app_users(id),
  assigned_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The call (row I2.2).
  call_id            TEXT,
  started_at         TIMESTAMPTZ,
  ended_at           TIMESTAMPTZ,
  -- Row I1.4: each seat's answer. [{ userId, seat, at }] for the seats held now that accepted;
  -- [{ userId, seat, reason, at }] for every decline, kept across reassignments.
  acceptances        JSONB NOT NULL DEFAULT '[]'::jsonb,
  declines           JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Why a cancelled round was cancelled: { reason, note, by, at } (lib/interviews/cancel.ts). NULL otherwise.
  cancellation       JSONB,
  -- The candidate's "I can't make this time": { at, note } (lib/interviews/cant-make.ts). NULL otherwise.
  cant_make          JSONB,
  -- Bumped by every write; a write names the revision it was made against (compare-and-set).
  revision           INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  -- The overdue-scorecard reminder's once-only marks, one "round|seat|end" key per seat rung (lib/interviews/overdue-sweep.ts).
  -- Kept with the round so a restart does not ring again; claiming one does not bump revision.
  overdue_rung       JSONB NOT NULL DEFAULT '[]',
  -- Scorecards a seat no longer owes: [{ userId, by, at, reason, closed? }] (lib/interviews/waive.ts). Empty until one is waived.
  waivers            JSONB NOT NULL DEFAULT '[]'
);
ALTER TABLE interviews DROP COLUMN IF EXISTS invite_token_hash;
-- When the lead started it (the record's clock and header show when it ran, not when it was set for); for tables made before it.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
-- Columns a table created by an early copy of this file lacks (the panel's answers and the compare-and-set revision):
-- added here so a re-apply on an existing cluster brings it level with a fresh load.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS acceptances JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS declines JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
-- Why a cancelled round was cancelled: { reason, note, by, at } (lib/interviews/cancel.ts). NULL on every other round.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS cancellation JSONB;
-- The candidate's "I can't make this time": { at, note } (lib/interviews/cant-make.ts). NULL while there is none.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS cant_make JSONB;
-- The overdue reminder's once-only marks (lib/interviews/overdue-sweep.ts). An empty list until a seat is rung.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS overdue_rung JSONB NOT NULL DEFAULT '[]';
-- Waived scorecards (lib/interviews/waive.ts). An empty list until one is waived.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS waivers JSONB NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS interviews_application_idx ON interviews (application_id);
CREATE INDEX IF NOT EXISTS interviews_lead_idx ON interviews (lead_id);

-- ── consents (row I2.3) ─────────────────────────────────────────────────────
-- The candidate's three answers (decision 5): one current row per interview.
-- Each answer has the time it last took its present value; `notice_version` is
-- the notice the current answers were given under. `history` is append-only,
-- one entry per answer sent: [{ at, noticeVersion, recording, transcription,
-- milo, miloForcedOff }]. Milo needs the transcript, so the row cannot say yes
-- to Milo and no to the transcript. Nothing here is defaulted to yes. A write
-- names the revision it was made against (compare-and-set).
CREATE TABLE IF NOT EXISTS interview_consents (
  interview_id      TEXT PRIMARY KEY REFERENCES interviews(id),
  notice_version    TEXT NOT NULL,
  recording         BOOLEAN NOT NULL,
  recording_at      TIMESTAMPTZ NOT NULL,
  transcription     BOOLEAN NOT NULL,
  transcription_at  TIMESTAMPTZ NOT NULL,
  milo              BOOLEAN NOT NULL,
  milo_at           TIMESTAMPTZ NOT NULL,
  answered_at       TIMESTAMPTZ NOT NULL,
  changed_at        TIMESTAMPTZ NOT NULL,
  history           JSONB NOT NULL DEFAULT '[]'::jsonb,
  revision          INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (transcription OR NOT milo)
);

-- ── Milo's suggestions (row I3.3) ──────────────────────────────────────────
-- The suggestion log (decision 8): append-only, one row per time the coach was
-- asked to think in an interview. A suggestion carries its text, competency,
-- the transcript words it builds on, when it was made and shown, the lead's
-- answer and when, whether Milo spoke it (row I3.5), the model id and the
-- prompt version. A dropped attempt keeps only its code in `dropped`: no text,
-- competency or quote. `call_id` and `through_seq` say which transcript lines
-- the attempt read. Rows are only appended, filled once (`shown_at`, `answer`),
-- or removed by retention.
CREATE TABLE IF NOT EXISTS interview_suggestions (
  id              TEXT PRIMARY KEY,
  interview_id    TEXT NOT NULL REFERENCES interviews(id),
  call_id         TEXT,
  through_seq     INTEGER NOT NULL DEFAULT 0 CHECK (through_seq >= 0),
  text            TEXT NOT NULL DEFAULT '',
  competency_id   TEXT,
  based_on        TEXT,
  made_at         TIMESTAMPTZ NOT NULL,
  shown_at        TIMESTAMPTZ,
  answer          TEXT CHECK (answer IN ('ask', 'milo-ask', 'skip')),
  answered_at     TIMESTAMPTZ,
  spoken          BOOLEAN NOT NULL DEFAULT FALSE,
  model_id        TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  dropped         TEXT CHECK (dropped IN ('malformed', 'off-kit', 'too-long', 'unsourced', 'judges', 'personal', 'timeout', 'error', 'nothing')),
  CHECK ((dropped IS NULL) = (competency_id IS NOT NULL)),
  CHECK (dropped IS NULL OR (text = '' AND based_on IS NULL AND answer IS NULL)),
  CHECK ((answer IS NULL) = (answered_at IS NULL))
);
CREATE INDEX IF NOT EXISTS interview_suggestions_interview_idx ON interview_suggestions (interview_id, made_at);

-- ── Milo's recap (row I5.2) ──────────────────────────────────────────────────
-- One per interview, written once at the first open and kept: evidence per
-- competency, each statement with the transcript line it rests on and a quote
-- of it, and the competencies nothing bore on. Never a rating (decision 6).
-- `content` is { competencies: [{ id, evidence: [{ text, seq, quote }] }],
-- notCovered: [id] }. `failed` when every attempt was dropped: no content.
-- `dropped_codes` holds only the codes of the dropped attempts, never text.
CREATE TABLE IF NOT EXISTS interview_recaps (
  interview_id    TEXT PRIMARY KEY REFERENCES interviews(id),
  state           TEXT NOT NULL CHECK (state IN ('ready', 'failed')),
  content         JSONB NOT NULL DEFAULT '{"competencies": [], "notCovered": []}'::jsonb,
  written_at      TIMESTAMPTZ NOT NULL,
  model_id        TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  attempts        INTEGER NOT NULL CHECK (attempts BETWEEN 1 AND 3),
  dropped_codes   TEXT[] NOT NULL DEFAULT '{}',
  dropped_claims  INTEGER NOT NULL DEFAULT 0 CHECK (dropped_claims >= 0)
);

-- Who opened the recap, with their ratings as they stood (rate first,
-- decision 14). The first open wins; the scorecard's changed_after_recap
-- compares against it. `ratings` is [{ competencyId, rating 1..4 }].
CREATE TABLE IF NOT EXISTS interview_recap_opens (
  interview_id    TEXT NOT NULL REFERENCES interviews(id),
  interviewer_id  TEXT NOT NULL REFERENCES app_users(id),
  ratings         JSONB NOT NULL,
  opened_at       TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (interview_id, interviewer_id)
);

-- The model calls made toward a recap not yet written (hardening H4): one row
-- per attempt, claimed before the call (the key stops two opens taking the same
-- attempt), given its code when it is dropped (`code` NULL while in flight or
-- if the process stopped mid-call: it still counts). They hold "at most three
-- calls per interview" across a restart; writing the recap row clears them.
CREATE TABLE IF NOT EXISTS interview_recap_attempts (
  interview_id    TEXT NOT NULL REFERENCES interviews(id),
  attempt         INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  code            TEXT CHECK (code IN ('malformed', 'judges', 'personal', 'timeout', 'error')),
  made_at         TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (interview_id, attempt)
);

-- ── scorecards ──────────────────────────────────────────────────────────────
-- One interviewer's judgement of one interview. A submitted scorecard is never
-- edited: a correction is a new version (decision 14). `ratings` is
-- [{ competencyId, rating 1..4, note }]. Milo never writes one (decision 6).
CREATE TABLE IF NOT EXISTS interview_scorecards (
  id                   TEXT PRIMARY KEY,
  interview_id         TEXT NOT NULL REFERENCES interviews(id),
  interviewer_id       TEXT NOT NULL REFERENCES app_users(id),
  ratings              JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommendation       TEXT NOT NULL CHECK (recommendation IN ('strong-no', 'no', 'yes', 'strong-yes')),
  summary              TEXT NOT NULL DEFAULT '',
  submitted_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  changed_after_recap  BOOLEAN NOT NULL DEFAULT FALSE,
  correction_reason    TEXT,
  red_flags_seen       JSONB NOT NULL DEFAULT '[]'::jsonb,
  milo_advice          JSONB,
  UNIQUE (interview_id, interviewer_id, version)
);
CREATE INDEX IF NOT EXISTS interview_scorecards_interview_idx ON interview_scorecards (interview_id);
-- Row I5.3 (round 4): why a version corrects the one before it; NULL on a first version.
ALTER TABLE interview_scorecards ADD COLUMN IF NOT EXISTS correction_reason TEXT;
-- A board round's red flags the author ticked (the answer key's checklist), never scored; '[]' when none.
ALTER TABLE interview_scorecards ADD COLUMN IF NOT EXISTS red_flags_seen JSONB NOT NULL DEFAULT '[]'::jsonb;
-- Milo's recommendation as the author was shown it when they submitted (ledger C-9), with its rule; NULL when the setting was off.
ALTER TABLE interview_scorecards ADD COLUMN IF NOT EXISTS milo_advice JSONB;

-- ── the coach log (row I3.6) ────────────────────────────────────────────────
-- Everything Milo showed the panel privately (decision 8): the lead's private
-- questions with Milo's answer and its quoted lines (`kind` 'answer'), and the
-- question plan's drafts (`kind` 'plan', row I3.10). `answer` is empty with a
-- `code` when nothing was shown (a dropped answer, or a question refused before
-- any model). Rows are only appended, or removed by retention.
CREATE TABLE IF NOT EXISTS interview_coach_log (
  id              TEXT PRIMARY KEY,
  interview_id    TEXT NOT NULL REFERENCES interviews(id),
  kind            TEXT NOT NULL CHECK (kind IN ('answer', 'plan')),
  asked_by        TEXT NOT NULL,
  question        TEXT NOT NULL DEFAULT '',
  answer          TEXT NOT NULL DEFAULT '',
  sources         JSONB NOT NULL DEFAULT '[]'::jsonb,
  code            TEXT CHECK (code IN ('malformed', 'too-long', 'unsourced', 'judges', 'personal', 'off-kit', 'nothing', 'timeout', 'error', 'refused-judgement', 'refused-personal')),
  asked_at        TIMESTAMPTZ NOT NULL,
  model_id        TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  CHECK (code IS NULL OR (answer = '' AND sources = '[]'::jsonb))
);
CREATE INDEX IF NOT EXISTS interview_coach_log_interview_idx ON interview_coach_log (interview_id, asked_at);

-- ── what Milo said in the call (rows I3.5, I3.8; decisions 9, 10) ───────────
-- One row per time the server put approved words in the call (an approved
-- question, or Milo's answer to the candidate's fixed requests), written before
-- the words are posted or said; only `spoken` is ever set afterwards.
CREATE TABLE IF NOT EXISTS interview_said_log (
  id              TEXT PRIMARY KEY,
  interview_id    TEXT NOT NULL REFERENCES interviews(id),
  call_id         TEXT,
  kind            TEXT NOT NULL CHECK (kind IN ('question', 'answer')),
  source          TEXT NOT NULL CHECK (source IN ('suggestion', 'kit', 'repeat', 'time', 'refusal', 'intro', 'tests', 'imports', 'helper', 'ack', 'probe')),
  question_id     TEXT,
  suggestion_id   TEXT,
  text            TEXT NOT NULL,
  asked_by        TEXT NOT NULL,
  said_at         TIMESTAMPTZ NOT NULL,
  spoken          BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS interview_said_log_interview_idx ON interview_said_log (interview_id, said_at);
-- `spoken_part`: the line was cut part way on the voice (a later word was not the approved text's, or the voice stopped); the
-- words heard before the cut. `spoken` stays false. 18 November (review 1, item 5).
ALTER TABLE interview_said_log ADD COLUMN IF NOT EXISTS spoken_part TEXT CHECK (spoken_part IS NULL OR char_length(spoken_part) <= 1500);
-- Milo's introduction (`intro`) and its line after one of its interview tools wrote into the pad (`tests`, `imports`, `helper`), and "On it." while a slow one works (`ack`), 18 November. Tables made before
-- carry the five-source list; replace it by name. `probe`: a probing question an interviewer had Milo ask the candidate, 20 November.
ALTER TABLE interview_said_log DROP CONSTRAINT IF EXISTS interview_said_log_source_check;
ALTER TABLE interview_said_log ADD CONSTRAINT interview_said_log_source_check
  CHECK (source IN ('suggestion', 'kit', 'repeat', 'time', 'refusal', 'intro', 'tests', 'imports', 'helper', 'ack', 'probe'));
-- `posted`: the words reached the call chat (the candidate read them). A row is written before that, so one whose post never
-- happened (Milo not in the call, the post refused) stays false and is no question the candidate was asked.
-- Rows written before the column are backfilled once, as the column is added (the DO block makes it repeatable without
-- touching later rows): the post was tried for every row that had a call and none without one, and those rows, spoken or
-- only in the chat, were what the recap showed, so a row with a call (or spoken) is posted.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'interview_said_log' AND column_name = 'posted') THEN
    ALTER TABLE interview_said_log ADD COLUMN posted BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE interview_said_log SET posted = TRUE WHERE spoken OR call_id IS NOT NULL;
  END IF;
END $$;

-- ── invites (row I2.1) ──────────────────────────────────────────────────────
-- The candidate's link. The token is 32 random bytes; only its SHA-256 is kept,
-- so a read of this table hands nobody a working link. One live invite per
-- interview: issuing revokes the one before in the same statement, and the
-- partial unique index holds the table to it. `expires_at` is the ceiling (30
-- days after issue); the live expiry also follows the interview's time
-- (lib/interviews/invite/rules.ts). `session_hash` names the one live guest
-- session: a new opening of the link replaces it. This table is the truth about invites.
CREATE TABLE IF NOT EXISTS interview_invites (
  id               TEXT PRIMARY KEY,
  interview_id     TEXT NOT NULL REFERENCES interviews(id),
  token_hash       TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  issued_by        TEXT NOT NULL REFERENCES app_users(id),
  issued_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMPTZ NOT NULL,
  revoked_at       TIMESTAMPTZ,
  revoked_by       TEXT REFERENCES app_users(id),
  first_opened_at  TIMESTAMPTZ,
  last_opened_at   TIMESTAMPTZ,
  open_count       INTEGER NOT NULL DEFAULT 0 CHECK (open_count >= 0),
  session_hash     TEXT,
  -- The waiting room for the current guest session (row I2.2; lib/interviews/invite/admission.ts): a new exchange resets it.
  admission_state  TEXT NOT NULL DEFAULT 'not-knocked' CHECK (admission_state IN ('not-knocked', 'waiting', 'admitted', 'turned-away')),
  knocked_at       TIMESTAMPTZ,
  admission_decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS interview_invites_interview_idx ON interview_invites (interview_id, issued_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS interview_invites_one_live_idx ON interview_invites (interview_id) WHERE revoked_at IS NULL;

-- Row I2.2 (round 3): the waiting room's columns, for a database made before them.
ALTER TABLE interview_invites ADD COLUMN IF NOT EXISTS admission_state TEXT NOT NULL DEFAULT 'not-knocked' CHECK (admission_state IN ('not-knocked', 'waiting', 'admitted', 'turned-away'));
ALTER TABLE interview_invites ADD COLUMN IF NOT EXISTS knocked_at TIMESTAMPTZ;
ALTER TABLE interview_invites ADD COLUMN IF NOT EXISTS admission_decided_at TIMESTAMPTZ;

-- ── deletion log (row I6.3) ─────────────────────────────────────────────────
-- One row per deletion: a candidate's request (requested_by the recruiter who
-- asked) or a sweep whose period ran out (requested_by NULL). What was removed
-- is kinds and counts only ([{ kind, count }]); what is left is [{ kind, why,
-- retry }]. Never content, a name, an address or a file name. A row with
-- something left to retry has no done_at, and the next sweep finishes it
-- (lib/interviews/retention/service.ts).
CREATE TABLE IF NOT EXISTS interview_deletions (
  id             TEXT PRIMARY KEY,
  candidate_id   TEXT NOT NULL REFERENCES interview_candidates(id),
  interview_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason         TEXT NOT NULL CHECK (reason IN ('request', 'media-period', 'record-period')),
  requested_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  requested_by   TEXT REFERENCES app_users(id),
  due_by         TIMESTAMPTZ NOT NULL,
  done_at        TIMESTAMPTZ,
  removed        JSONB NOT NULL DEFAULT '[]'::jsonb,
  left_behind    JSONB NOT NULL DEFAULT '[]'::jsonb,
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  revision       INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
CREATE INDEX IF NOT EXISTS interview_deletions_candidate_idx ON interview_deletions (candidate_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS interview_deletions_open_idx ON interview_deletions (requested_at) WHERE done_at IS NULL;

-- ── the panel's notice (decision 5, its last sentence) ──────────────────────
-- One row per interviewer and notice version: the interviewer acknowledged the
-- candidate's notice (lib/interviews/consent/notice.ts) on their way to
-- accepting a seat, so they know the call records and transcribes them too.
-- "Once": a second acknowledgement of the same version keeps the first. Not
-- consent: an Accept is refused until the current version is acknowledged.
-- `interview_id` is the round they were accepting when they acknowledged it.
CREATE TABLE IF NOT EXISTS interview_panel_notices (
  user_id          TEXT NOT NULL REFERENCES app_users(id),
  notice_version   TEXT NOT NULL,
  acknowledged_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  interview_id     TEXT NOT NULL REFERENCES interviews(id),
  PRIMARY KEY (user_id, notice_version)
);

-- ── the pad log (row I4.3; decision 12) ─────────────────────────────────────
-- A technical round's code pad as timed events: each edit (where and how many
-- characters, never which), each paste (how many characters and lines, pasted
-- or dropped), the language, a question inserted from the kit, and snapshots of
-- the whole text (the only rows that carry text, at most 64 KB each). Who wrote
-- it is a staff id (side `panel`) or the invite's guest id (side `candidate`).
-- `seq` only grows within an interview: the store gives each post the next
-- numbers after the last, and the primary key refuses a repeat. `at` is the
-- server's time, `client_at` the browser's. Append-only; rows leave by
-- interview through retention (decision 17: the code log is media, 90 days).
-- Panel side only (decision 4).
-- The whiteboard's checkpoints (WHITEBOARD-PLAN step 1; middleware/src/lib/interviews/board/snapshots.ts): the board's
-- elements as JSON, posted by the lead's room while a board round is live, append-only, capped per interview in the
-- service, erased with the interview's media.
CREATE TABLE IF NOT EXISTS interview_board_snapshots (
  interview_id  TEXT NOT NULL REFERENCES interviews(id),
  seq           INTEGER NOT NULL CHECK (seq >= 1),
  at            TIMESTAMPTZ NOT NULL,
  who_id        TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('panel', 'candidate')),
  elements      INTEGER NOT NULL CHECK (elements >= 0),
  scene         TEXT NOT NULL CHECK (octet_length(scene) <= 524288),
  PRIMARY KEY (interview_id, seq)
);

CREATE TABLE IF NOT EXISTS interview_pad_events (
  interview_id  TEXT NOT NULL REFERENCES interviews(id),
  seq           INTEGER NOT NULL CHECK (seq >= 1),
  at            TIMESTAMPTZ NOT NULL,
  client_at     TIMESTAMPTZ NOT NULL,
  who_id        TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('panel', 'candidate', 'milo')),
  kind          TEXT NOT NULL CHECK (kind IN ('edit', 'paste', 'snapshot', 'language', 'insert', 'tests', 'imports', 'helper', 'reveal')),
  from_pos      INTEGER CHECK (from_pos >= 0),
  inserted      INTEGER CHECK (inserted >= 0),
  deleted       INTEGER CHECK (deleted >= 0),
  doc_length    INTEGER CHECK (doc_length >= 0),
  lines         INTEGER CHECK (lines >= 0),
  via           TEXT CHECK (via IN ('paste', 'drop')),
  language      TEXT,
  question_id   TEXT,
  text          TEXT CHECK (octet_length(text) <= 65536),
  PRIMARY KEY (interview_id, seq),
  CHECK ((kind = 'snapshot') = (text IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS interview_pad_events_snapshot_idx ON interview_pad_events (interview_id, seq) WHERE kind = 'snapshot';
-- Milo's own edits (18 November): what its interview tools write into the pad, by the server (side `milo`): test cases (kind
-- `tests`), import lines (kind `imports`) or a helper (kind `helper`), with where the text starts, its characters and lines, and the snapshot taken as
-- it wrote them. The lead's reveal of a question's provided design (kind `reveal`, 19 November) is written by the server
-- once per question. Tables made before carry the older lists.
ALTER TABLE interview_pad_events DROP CONSTRAINT IF EXISTS interview_pad_events_side_check;
ALTER TABLE interview_pad_events ADD CONSTRAINT interview_pad_events_side_check CHECK (side IN ('panel', 'candidate', 'milo'));
ALTER TABLE interview_pad_events DROP CONSTRAINT IF EXISTS interview_pad_events_kind_check;
ALTER TABLE interview_pad_events ADD CONSTRAINT interview_pad_events_kind_check
  CHECK (kind IN ('edit', 'paste', 'snapshot', 'language', 'insert', 'tests', 'imports', 'helper', 'reveal'));

-- ── what the lead lets Milo do for the candidate (18 November) ─────────────
-- One row per interview once the lead has changed a setting; no row reads as the defaults (off). `candidate_may_ask`: the
-- candidate may ask Milo to change the pad for them (test cases, an import). Each change keeps who and when; the last one wins.
CREATE TABLE IF NOT EXISTS interview_milo_settings (
  interview_id  TEXT PRIMARY KEY REFERENCES interviews(id),
  candidate_may_ask BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by    TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL
);
-- ── runs (decision 13, "The run interface"; row I4.4) ───────────────────────
-- One row per run of a technical interview, keyed by the interview and the
-- caller's run id (a repeat of the id returns this row and starts nothing).
-- The request's language, entrypoint, each file's path and size, and the
-- submitted source itself (the code log's companion for playback); who started
-- it and their side; the status and its times; the events, each with the run's
-- `seq` and the interview-wide order `n` a reconnecting reader resumes from;
-- and the result, written once. `hold_id` / `spend_source_id` are the run's
-- money (decision 18), so a run a restart left in flight can give it back.
-- Media for retention (decision 17): removed with the code log.
CREATE TABLE IF NOT EXISTS interview_runs (
  interview_id     TEXT NOT NULL REFERENCES interviews(id),
  run_id           TEXT NOT NULL,
  language         TEXT NOT NULL CHECK (language IN ('python', 'swift', 'javascript', 'typescript', 'java', 'go', 'cpp')),
  entrypoint       TEXT NOT NULL,
  files            JSONB NOT NULL DEFAULT '[]'::jsonb,
  source           JSONB NOT NULL DEFAULT '[]'::jsonb,
  stdin            TEXT,
  started_by_id    TEXT NOT NULL,
  started_by_name  TEXT NOT NULL,
  started_by_side  TEXT NOT NULL CHECK (started_by_side IN ('panel', 'candidate')),
  status           TEXT NOT NULL CONSTRAINT interview_runs_status_check CHECK (status IN ('queued', 'compiling', 'running', 'succeeded', 'failed', 'compile_error', 'timed_out', 'runner_timeout', 'memory_exceeded', 'cancelled', 'internal_error')),
  queued_at        TIMESTAMPTZ NOT NULL,
  started_at       TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ,
  result           JSONB,
  events           JSONB NOT NULL DEFAULT '[]'::jsonb,
  hold_id          TEXT,
  spend_source_id  TEXT,
  PRIMARY KEY (interview_id, run_id),
  CHECK ((result IS NULL) = (ended_at IS NULL))
);
CREATE INDEX IF NOT EXISTS interview_runs_unfinished_idx ON interview_runs (queued_at) WHERE result IS NULL;
-- Clusters created before `runner_timeout` (the runner never started the program) carry the ten-status list, which refuses
-- that result; replace the rule by name (a re-run drops and re-adds the same rule).
ALTER TABLE interview_runs DROP CONSTRAINT IF EXISTS interview_runs_status_check;
ALTER TABLE interview_runs ADD CONSTRAINT interview_runs_status_check CHECK (status IN ('queued', 'compiling', 'running', 'succeeded', 'failed', 'compile_error', 'timed_out', 'runner_timeout', 'memory_exceeded', 'cancelled', 'internal_error'));

-- An interviewer's private notes on one round, and their scorecard draft (gap audit 2026-11-20, section 5;
-- lib/interviews/private-notes.ts). One row per seat per interview; only its author reads or writes it, decided above
-- the store. Each save is a compare-and-set on `revision`. Media for retention (decision 17): removed with the
-- recording, at once on a deletion request. A draft is deleted when its author submits.
CREATE TABLE IF NOT EXISTS interview_private_notes (
  interview_id  TEXT NOT NULL REFERENCES interviews(id),
  author_id     TEXT NOT NULL,
  body          TEXT NOT NULL CHECK (char_length(body) <= 10000),
  revision      INTEGER NOT NULL CHECK (revision >= 1),
  updated_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (interview_id, author_id)
);
CREATE TABLE IF NOT EXISTS interview_scorecard_drafts (
  interview_id  TEXT NOT NULL REFERENCES interviews(id),
  author_id     TEXT NOT NULL,
  based_on      INTEGER NOT NULL CHECK (based_on >= 0),
  draft         JSONB NOT NULL,
  revision      INTEGER NOT NULL CHECK (revision >= 1),
  updated_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (interview_id, author_id)
);
