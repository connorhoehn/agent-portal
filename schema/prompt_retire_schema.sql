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
