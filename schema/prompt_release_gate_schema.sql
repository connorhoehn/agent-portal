-- Ledger AU-3: the release gate reads where each eval pass rate came from,
-- per row, and records what a release stood on.
--
-- eval_source:   who wrote eval_pass_rate. 'model' only from the eval
--                runner's model path (middleware providers/prompt-evals.ts,
--                recordModelEvalRun); 'simulated' from the mock's simulator;
--                'manual' for a rate typed through PUT /api/iq/prompts/meta.
--                NULL (a rate written before this column) counts as manual.
--                Outside development only 'model' releases a version.
-- release_basis: what the last release of this version stood on: 'model', or
--                'simulated' for a release made on a simulated eval under
--                INSECURE_DEV_MODE. Shown on the library page and in the
--                version history as that, never as a plain pass.
--
-- Columns only, on a table the app role already writes; no new grants.
-- Idempotent: ADD COLUMN IF NOT EXISTS, and each CHECK is named and dropped
-- before it is added. The offline twin is the `prompt-lifecycle` fixture
-- (middleware/src/mock/prompt-pointers.ts).

ALTER TABLE observability.prompt_version_meta
  ADD COLUMN IF NOT EXISTS eval_source text,
  ADD COLUMN IF NOT EXISTS release_basis text;

ALTER TABLE observability.prompt_version_meta
  DROP CONSTRAINT IF EXISTS prompt_version_meta_eval_source_check;
ALTER TABLE observability.prompt_version_meta
  ADD CONSTRAINT prompt_version_meta_eval_source_check CHECK (eval_source IN ('model', 'simulated', 'manual'));

ALTER TABLE observability.prompt_version_meta
  DROP CONSTRAINT IF EXISTS prompt_version_meta_release_basis_check;
ALTER TABLE observability.prompt_version_meta
  ADD CONSTRAINT prompt_version_meta_release_basis_check CHECK (release_basis IN ('model', 'simulated'));
