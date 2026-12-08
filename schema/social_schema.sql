-- The social tenant's middleware-owned tables.
--
-- Chat state itself — messages, membership, read receipts, the per-user
-- conversations index — is NOT here: it lives in DynamoDB (chat-messages /
-- chat-members / chat-reads / chat-conversations, OrgIQ-Social) behind
-- realtime-modules' DynamoChatStore. This file holds what the chat store has
-- no place for: the channel DIRECTORY, i.e. the name, description and
-- privacy of each `social:ch:<slug>` channel, so the Channels page can list
-- channels a user has not joined yet. Membership of a channel is its
-- chat-members rows, never a column here.
--
-- Idempotent: safe to re-run (schema/load_schema.py loads it after identity).

CREATE TABLE IF NOT EXISTS social_channels (
  tenant       TEXT        NOT NULL DEFAULT 'social',
  slug         TEXT        NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name         TEXT        NOT NULL,
  description  TEXT,
  privacy      TEXT        NOT NULL DEFAULT 'public' CHECK (privacy IN ('public', 'private')),
  created_by   TEXT        NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, slug)
);

-- A channel is closed with a reason, never deleted (ledger S-2, audit CM-7):
-- archived it is read-only and leaves the default list; restore clears all three.
ALTER TABLE social_channels ADD COLUMN IF NOT EXISTS archived_at    TIMESTAMPTZ;
ALTER TABLE social_channels ADD COLUMN IF NOT EXISTS archived_by    TEXT;
ALTER TABLE social_channels ADD COLUMN IF NOT EXISTS archive_reason TEXT;

-- Context bindings: a
-- `social:` channel attached to something in ANOTHER tenant — an orgiq
-- initiative today (`initiative:p-auth-migration` → `social:ch:auth-migration`),
-- an assessment document later. `tenant` is the CONTEXT's tenant, not
-- `social`: the row is how an orgiq page learns which social channel is its
-- discussion, and reading it needs a grant in both (routes/social.ts
-- `/bindings`). One channel per context; a channel may serve several.
CREATE TABLE IF NOT EXISTS social_bindings (
  tenant        TEXT        NOT NULL,
  -- The kinds the BFF binds (routes/social.ts BINDING_CONTEXT_TENANT): 'initiative' (orgiq projects.id),
  -- 'document' (assessment), 'team' (orgiq teams.id — the Communication plane's "My org teams").
  context_kind  TEXT        NOT NULL CHECK (context_kind ~ '^[a-z][a-z-]{0,31}$'),
  context_id    TEXT        NOT NULL,
  channel       TEXT        NOT NULL CHECK (channel ~ '^social:'),
  created_by    TEXT        NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, context_kind, context_id)
);

-- A moderator's removal of someone else's message (ledger S-2, audit CM-8,
-- CM-25): the channel, the author, the moderator, when and why. The message's
-- text is not kept here; the chat store blanks it. Append-only.
CREATE TABLE IF NOT EXISTS social_moderation_log (
  tenant        TEXT        NOT NULL DEFAULT 'social',
  id            TEXT        NOT NULL,
  channel       TEXT        NOT NULL,
  message_id    TEXT        NOT NULL,
  author_id     TEXT        NOT NULL,
  moderator_id  TEXT        NOT NULL,
  removed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason        TEXT        NOT NULL,
  PRIMARY KEY (tenant, id)
);
-- S-2: the log also keeps team removals and setting changes (kind), with a kind-specific detail.
ALTER TABLE social_moderation_log ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'message-removed';
ALTER TABLE social_moderation_log ADD COLUMN IF NOT EXISTS detail TEXT;
CREATE INDEX IF NOT EXISTS social_moderation_log_channel ON social_moderation_log (tenant, channel, removed_at DESC);

-- S-2 (CM-9): Social's workspace settings, one row per key (first: channel-creation = moderators | admins).
CREATE TABLE IF NOT EXISTS social_settings (
  tenant      TEXT        NOT NULL DEFAULT 'social',
  key         TEXT        NOT NULL,
  value       TEXT        NOT NULL,
  updated_by  TEXT        NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, key)
);

-- A guest link to one recording (ledger S-12, audit AU-12). Only the token's
-- SHA-256 is kept; revoking sets revoked_at, never deletes, so each row is also
-- the record of who shared, who revoked and how often it was opened.
CREATE TABLE IF NOT EXISTS social_recording_shares (
  tenant          TEXT        NOT NULL DEFAULT 'social',
  id              TEXT        NOT NULL,
  recording_id    TEXT        NOT NULL,
  token_hash      TEXT        NOT NULL,
  created_by      TEXT        NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  revoked_by      TEXT,
  open_count      INTEGER     NOT NULL DEFAULT 0,
  last_opened_at  TIMESTAMPTZ,
  PRIMARY KEY (tenant, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS social_recording_shares_token ON social_recording_shares (token_hash);
CREATE INDEX IF NOT EXISTS social_recording_shares_recording ON social_recording_shares (tenant, recording_id, created_at DESC);

-- S-10 (CM-33): a person's own mute and hide for one of their direct messages
-- (middleware/src/lib/social-dm-preferences.ts). Keyed by the person, no tenant:
-- the DM shows in every tenant's bottom bar; the routes touch only the caller's rows.
-- hidden_at: the DM leaves the person's list until a message newer than it arrives.
CREATE TABLE IF NOT EXISTS social_dm_preferences (
  user_sub    TEXT        NOT NULL,
  channel     TEXT        NOT NULL,
  muted       BOOLEAN     NOT NULL DEFAULT false,
  hidden_at   TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_sub, channel)
);
