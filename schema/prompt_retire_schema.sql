-- Ledger W-7: an Agent library asset can be retired.
--
-- Retiring is governance metadata, not a Bedrock delete: the prompt stays in
-- Bedrock Prompt Management, the library, Prompt Studio and Search stop
-- listing it, and a restore puts it back. The status joins the lifecycle
-- values observability_sprint6_prompt_history_schema.sql allows.
-- See middleware/src/providers/prompt-library.ts (setAssetRetired).

ALTER TABLE observability.prompt_version_meta
  DROP CONSTRAINT IF EXISTS prompt_version_meta_lifecycle_status_check;

ALTER TABLE observability.prompt_version_meta
  ADD CONSTRAINT prompt_version_meta_lifecycle_status_check CHECK (lifecycle_status IN (
    'draft', 'published', 'deployed', 'promoted', 'rolled_back', 'superseded', 'retired'
  ));

-- The status each version had before it was retired, so a restore puts back
-- what was there (deployed, promoted, rolled_back…) rather than guessing
-- `published`; the mock keeps the same memory (mock/prompt-library.ts,
-- statusBeforeRetire). NULL on a version that is not retired, and on one
-- retired before this column existed (a restore then falls back to
-- draft/published).
ALTER TABLE observability.prompt_version_meta
  ADD COLUMN IF NOT EXISTS status_before_retire text CHECK (status_before_retire IN (
    'draft', 'published', 'deployed', 'promoted', 'rolled_back', 'superseded'
  ));
