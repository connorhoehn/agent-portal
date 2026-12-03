# Engineering health

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

What stands between this codebase and running somewhere other than a local mock world: mock-only features, tests, CI, the dependency repositories, first run, deploy and repository hygiene. Read from code; nothing was run.

## Engineering health

### Summary
Most of the app can leave the mock: the large providers each have a SQL branch beside the fixture one, and the Candidates and Milo stores have SQL twins. What cannot leave is the Access tenant, design reviews, runbooks and run reports, runbook candidates and prompt evals, which exist only as fixtures or simulations, and the pipeline queues and search index, which run in process once deployed. A first deploy to a new account stops at the database login, because the step that creates the service roles is not in the deploy script, and there is no deploy runbook. The real-store code is also the least tested: about 97 Postgres tests, 240 Python tests and 30 Redis and DynamoDB tests never run in CI, which runs no browser spec and no journey either. The portal's `main` is green, but four dependency repositories are red for reasons in their code that the billing block (CI-1) hides, and ui-components publishes without running a test. The clean-up of 5 November left 758 references in the code to 101 documents that no longer exist. No live credential was found in tracked files or in history, but the lab account id sits in 13 tracked files outside the folder the ledger names, a provider account identifier is unredacted in a tracked voice recording, and commits on the public branch carry a work address.

Everything here was read, not run: no store, deploy, install or suite was exercised. The parts were written by this lane and four helpers and merged by script; the blocker and the top store findings were read a second time before they were kept.

**Verification.** A second agent re-read EH-1 to EH-29 against the code on 30 November. None was refuted. Eight were corrected on details and eleven were lowered in severity, EH-1 from blocker to major among them. A third agent then re-read EH-30 to EH-58, EH-60, EH-61 and EH-64, and spot-checked the tables: none was refuted and ten were corrected. Each checked finding ends with a "Verified" line that says what changed. EH-59, EH-62, EH-63 and EH-65 to EH-68, and five of the tables (features against a real store, feature flags, the README walk, first-run obstacles and deploy prerequisites), were not re-read; they rest on the first reading.

### Top gaps
1. EH-1 A first deploy leaves the middleware unable to log in to Aurora: the deploy script never creates the service roles.
2. EH-2 The Access tenant has no real store; outside the mock every call answers 503.
3. EH-3 Runbooks and run reports serve the mock fixtures outside the mock, and no deploy code gives them a table.
4. EH-4 Prompt eval results are simulated in every environment, and their pass rate gates a prompt's release.
5. EH-5 Design reviews are fixture-only in every environment.
6. EH-11 Ten opt-in Postgres suites (about 100 tests on the spend ledger, holds, budget periods, run controls and the Access and Candidates stores) never run in CI.
7. EH-6 Pipeline queues have no deployed transport.
8. EH-8 There is no deploy runbook; a first deploy depends on steps written only in code comments.
9. EH-21 The lab cloud account id sits in 13 tracked files outside `infra/`, among them demo data that spells out deployed resource names.
10. EH-7 The code cites 99 documents that no longer exist (a baseline CI holds to a ceiling), one of them in an error a user sees.

### Findings

#### EH-1: A first deploy leaves the middleware unable to log in to Aurora
- Severity: major
- Kind: missing
- Where: `infra/scripts/deploy.sh:1036-1042`; `schema/manifest.json:380-404`
- Evidence: READ. The middleware task uses the `orgiq_app_middleware` login (`infra/lib/aurora-stack.ts:237`; `infra/bin/app.ts:523`). That role, the graph reader and row-level security are created only by `schema/apply_all_seed.py --roles-only` (`schema/apply_all_seed.py:94`), and the manifest marks all three files kind `seed`, "demo data, never run by a deploy". On a fresh account `deploy.sh` runs only `apply --schema-only` after the stacks and then prints "Deploy complete". `infra/SECURITY-NOTES.md:119` says that without the roles step "every query fails to authenticate". Only the knowledge base's login has a custom resource, whose comment reads "created here so a fresh deploy can point the KB at it before anyone runs apply_all_seed.py" (`infra/lib/knowledge-base-stack.ts:212-215`). Not run; inferred from the code.
- Why: the roles step is written up only as "Migration order for an existing environment" (`infra/SECURITY-NOTES.md:107`), and the seed runner doubles as the role installer.
- Fix: run `apply_all_seed.py --roles-only` (or a roles-only manifest kind) from `deploy.sh` after the schema baseline, and give the three security files their own manifest kind. Size S. Repo: infra
- Ledger: new
- Verified: corrected, and lowered from blocker. No step in the deploy script creates the roles (`infra/scripts/deploy.sh:875,1037-1044` runs only `apply --schema-only`, which takes repeatable and versioned entries, `schema/migrate.py:415`). But the step is written down as a manual one (`infra/SECURITY-NOTES.md:112`, `docs/next-steps.md:466`) with a one-flag escape (`-c dbMasterSecret=true`, `infra/bin/app.ts:98`). Two things make it worse than a missing step: the health check answers 200 "degraded" when the datastore probe fails, because nothing sets `ORGIQ_RUNTIME_PROFILE` (`middleware/src/lib/health-handler.ts:56-61`), so the stack goes healthy and the script prints "Deploy complete"; and the roles file sets no default privileges (`schema/service_roles.sql:41`), so every later migration that adds a table needs the step run again by hand.

#### EH-2: The Access tenant has no real store; outside the mock every call answers 503
- Severity: major
- Kind: mock-only
- Where: `middleware/src/providers/access.ts:40-45`
- Evidence: READ. `function store(): void { if (!config.mock.aurora) throw new AppError(503, ACCESS_STORE_UNAVAILABLE); }` guards every read and write, and every function reads a fixture (`accessRequestsFixture.rows()` and its siblings). `grep -rln access_requests middleware/src` finds the table name only in the mock, in `lib/access/sql.ts` and in comments. `schema/manifest.json:359` says "NOT yet applied to Aurora".
- Why: the cluster half was written as statements (`middleware/src/lib/access/sql.ts`, proven by an opt-in Postgres test) but never wired. The provider's functions are synchronous, so wiring it changes every caller to `await`. The message a user receives names `docs/access-tenant-goal.md`, which no longer exists.
- Fix: make the provider asynchronous with the SQL half behind the same functions, apply `schema/access_schema.sql`, and add the Postgres test to a job that runs. Size L. Repo: middleware
- Ledger: new. P-1 lists "access tenant schema" as owed in a deploy, and H-1 calls "the access tenant is unfinished" a stale line; for the store it is still true.
- Verified: corrected. The guard is as described (`middleware/src/providers/access.ts:43-45`) and there is no second store. But `schema/manifest.json:356-358` lists the access schema as a repeatable entry, so the deploy already creates its tables; the "NOT yet applied to Aurora" remark at `:359` is stale. The fix is the provider: make it asynchronous with the SQL half behind the same functions, correct the manifest remark and the error text, and add the Postgres test to a job that runs. Size L.

#### EH-3: Runbooks and run reports serve the mock fixtures outside the mock, and nothing deployed gives them a table
- Severity: major
- Kind: mock-only
- Where: `middleware/src/lib/runbooks/store-select.ts:12`, `middleware/src/lib/run-reports/store-select.ts:14`, `middleware/src/lib/runbooks/store-dynamo.ts:40-47`
- Evidence: READ. `if (cfg.store !== 'dynamo') return new RowsRunbookStore(fixtureRunbookSources);` with `fixtureRunbookSources` imported from `../../mock/runbooks.js`. The store is `dynamo` only when `RUNBOOK_STORE`, `RUNBOOK_DYNAMODB_ENDPOINT` or `RUNBOOK_TABLE` is set; `git grep RUNBOOK_ -- infra k8s docker-compose.yml` finds nothing.
- Why: the selector follows its own variables, not `MOCK_AURORA`, and its default is the fixture. A deployed middleware with real Aurora would show seeded runbooks and reports as if they were its own, and lose every write on restart.
- Fix: add the table and the variable to the middleware stack, and make the default outside the mock a refusal that names the missing table. Size M. Repo: middleware, infra
- Ledger: new. Seen independently from the deploy code as well: no stack creates the table or sets the variable.
- Verified: confirmed by an independent re-read of the cited code. No `RUNBOOK_` variable or table exists anywhere in `infra`, `k8s`, the compose file, `scripts` or `.github`.

#### EH-4: Prompt eval results are simulated in every environment, and the pass rate gates a prompt's release
- Severity: major
- Kind: trust
- Where: `middleware/src/providers/prompt-evals.ts:182-216`, `:259-262`, `:282`
- Evidence: READ. `runEvals` takes its cases from `promptEvalCases.rows()` (a fixture) and its outputs from `simulateOutput`, which answers for two hard-coded asset ids and returns an empty string for any other. The comment says "No Bedrock call". Only the save of the run is behind the mock switch (`:282`); the comment at `:280` says `decideDeploy` reads `run.passRate`.
- Why: the eval machinery was built against a deterministic stand-in so tests do not flake, and the model call was never added.
- Fix: outside the mock, run the prompt through the model and store cases in a table; until then label the run as simulated wherever the pass rate is shown, and do not let it open a gate. Size M to L. Repo: middleware
- Ledger: new
- Verified: corrected. The simulation is as described (`middleware/src/providers/prompt-evals.ts:211-217,259-265`) and the run is saved to the fixture in every environment (`:274`). In the mock only, `:282` skips the write of the pass rate to `observability.prompt_version_meta`; outside the mock that write runs (`:284-290`). The library's readiness verdict (`middleware/src/routes/library.ts:48`) and the promotion gate (`middleware/src/lib/prompt-pointers.ts:222-230`) read that column, so what is gated is a prompt's release, not a deploy. The fixture holds five cases for two asset ids, so any other asset gets a null rate and "no eval baseline" permanently (`middleware/src/lib/prompt-contract.ts:280`).

#### EH-5: Design reviews are fixture-only in every environment
- Severity: major
- Kind: mock-only
- Where: `middleware/src/providers/design-reviews.ts:170-173`, served by `middleware/src/routes/designs.ts`
- Evidence: READ. `// Aurora path: schema/design_reviews_schema.sql — not yet wired; mock-first` followed by `void config;` and a read of the fixture. The file has no `config.mock` branch and no SQL.
- Why: the Design phase was built mock-first and the second branch was never written; writes change in-memory state.
- Fix: a SQL half over the existing schema file, or remove the surface from a deployed build. Size M. Repo: middleware
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. The lines are `middleware/src/providers/design-reviews.ts:172-174`. The schema file is in no manifest or loader, so the fix needs a manifest entry too.

#### EH-6: Pipeline queues have no deployed transport
- Severity: major
- Kind: missing
- Where: `middleware/src/config.ts:116-128`
- Evidence: READ. The comment: an unset `MESSAGE_QUEUE_URL` swaps in the in-process queue "with a boot warning". `git grep -l MESSAGE_QUEUE_URL -- infra k8s docker-compose.yml Tiltfile scripts` finds no file.
- Why: the message-queue service is a sibling repository that nothing in this repository builds, runs or deploys.
- Fix: either deploy the service and wire its address, or record that the in-process queue is the deployed design and what that costs (queued work is lost on restart and is not shared between two tasks). Size M. Repo: infra
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. A `durable` runtime profile exists that would refuse the memory queue (`middleware/src/lib/runtime-profile.ts:8-12,67`), but no deploy code selects it.

#### EH-7: 99 removed documents are still cited in the code
- Severity: minor
- Kind: docs
- Where: comments and messages across `middleware/src`, `portal/src`, `schema/`, `scripts/`, `infra/lib`
- Evidence: READ. Extracting every `docs/<name>.md` reference from those folders gives 129 distinct documents; 101 are not in the repository, across 758 references. The most cited: `docs/social-tenant-design.md` (93), `docs/layout-cascade.md` (62), `docs/agentic-flows-migration.md` (56), `docs/assessment-tenant.md` (41), `docs/access-tenant-design.md` (38), `docs/pipelines-tenant-goal.md` (36). One is in an error a user sees (`middleware/src/providers/access.ts:41`) and one in the schema manifest (`schema/manifest.json:359`).
- Why: the clean-up of 5 November removed the design and goal documents; the comments that lean on them for the "why" stayed. A new engineer following a comment's pointer finds nothing.
- Related: EH-9 counts the same loss for the guides cited from `infra/`, `k8s/`, the compose file and CI.
- Fix: restore the few design documents the code leans on most (the six above cover 326 references), and strip or rewrite the pointers to the rest in one scripted pass. Size M. Repo: portal, middleware
- Ledger: new
- Verified: corrected, and lowered from major. 127 distinct documents are cited in those folders; 99 are not in the repository, across 758 references. This is a known baseline: `scripts/docs/removed-docs.txt` lists 104 removed documents, and `scripts/docs/check-links.mjs` fails CI on any new dead reference or any growth of the list (`.github/workflows/ci.yml:65-70`). The user-visible error text is the part worth fixing first.
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-8: There is no deploy runbook, and a first deploy depends on steps written only in code comments
- Severity: major
- Kind: docs
- Where: `README.md:18`; `infra/` (no README); `docs/` (no deploy document)
- Evidence: READ. `git grep -i 'cdk bootstrap'` finds nothing outside `node_modules`. The two-phase image order is in `infra/lib/middleware-service-stack.ts:163-167` and `infra/lib/agentcore-runtime-stack.ts:15-40`. Of 98 CDK context keys read in `infra/bin` and `infra/lib`, 68 appear in no document. The only deploy document is `infra/docs/document-workspace-deployment.md` (75 lines, one feature). `infra/SECURITY-NOTES.md` is the nearest thing to a runbook and covers an existing environment.
- Why: the hand-over sweep deleted CLAUDE.md and the deploy plans, and nothing replaced them.
- Fix: one `infra/README.md`: prerequisites (bootstrap, environment file, model access, hand-made secrets), first-deploy order (foundation and Aurora, roles, images, the rest, portal publish), the context flags per feature, and the teardown notes from SECURITY-NOTES. Size M. Repo: infra
- Ledger: new (P-1 is about the deployed state, not the runbook)
- Verified: confirmed by an independent re-read of the cited code. There is no `cdk bootstrap` anywhere and `infra/` has no README. A recount gives 110 configuration keys with 66 undocumented (the finding says 98 and 68); the number depends on the method.

#### EH-9: Code and config cite 19 deleted guides, one of them from an error message
- Severity: minor
- Kind: docs
- Where: `infra/lib/agentcore-runtime-stack.ts:300`; `docker-compose.yml:99`; `infra/bin/app.ts:145,578`; `infra/lib/middleware-service-stack.ts:82,1002`; `infra/scripts/deploy.sh:849`; `k8s/crds/middleware-workload.yaml:8`
- Evidence: READ. A path check of every `docs/*.md` cited under `infra/`, `k8s/`, `docker-compose.yml`, `Tiltfile` and `.github/`: 19 of 27 do not exist, among them `social-calls-deploy-plan.md`, `deploy-via-operator.md`, `social-calls-local-stack.md`, `readonly-graph-role.md`, `github-app-tokens-runbook.md` and `deployment-enhancements/DE-20-schema-migrations.md`. The runtime stack throws `'readOnlyGraphRole cannot be disabled; apply docs/readonly-graph-role.md'`.
- Why: the guides were removed in the hand-over sweep; the code that points at them was not changed.
- Fix: restore the deploy-relevant guides from git history into `infra/docs/` (social calls, operator, read-only role, GitHub App, migrations) or rewrite the pointers to the new runbook (EH-8). Size M. Repo: infra
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. Lowered from major: 19 of 26 cited documents are missing (the finding says 27), the same baseline as EH-7, and it belongs with EH-8.

#### EH-10: The social compose profile has no guide and no start command a newcomer can find
- Severity: minor
- Kind: docs
- Where: `README.md:16`; `docker-compose.yml:99,133-141,247-254,340-347`
- Evidence: READ. The compose file says "Guide: docs/social-calls-local-stack.md", which is deleted. The profile builds three images from sibling repositories at fixed relative paths, with `ssh: default` and a `GH_TOKEN` build secret; realtime-examples is private (ledger CI-1). The only statement that the profile must be started with `node scripts/social-documents.mjs up` is a comment at `Tiltfile:14`; `scripts/README.md:46` says only "Local gateway helper; doc pointers removed".
- Why: the guide went in the hand-over sweep.
- Fix: a short section in the README: which repositories to clone where, which access each needs, the start command, and which features (calls, the document canvas) need it. Size S. Repo: other (README)
- Ledger: new (D-4 is about stale images on this machine)
- Verified: confirmed by an independent re-read of the cited code. Lowered from major: it is an optional profile whose start command can be found by search.
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-11: Ten Postgres real-store suites (about 100 tests, nine opt-in variables) have never run in CI, including the spend ledger, holds, budget periods, run controls, access and interviews stores
- Severity: major
- Kind: tests
- Where: `middleware/src/providers/__tests__/spend-ledger-postgres.test.ts:23` (and eight siblings), `.github/workflows/ci.yml` (no `services:`)
- Evidence: READ. `git grep -l -F REAL_SPEND_LEDGER_POSTGRES` (and the eight other `REAL_*_POSTGRES` names) returns only the test file; `ci.yml` has no database service and no `REAL_` variable; `scripts/merge-check.sh:73-80` runs `npm test` with none of them. Each file's header shows its own docker run line and container label.
- Why: Each suite is opt-in and needs its own labelled container, so no single command runs them all. The mock store is what every default run exercises. These suites are the only place the real SQL of money paths (spend ledger, holds, budget periods, run controls), authority-adjacent stores (access) and the interviews store runs, and they load the schema files unmodified, so they also catch schema drift.
- Fix: One script that starts one Postgres 16 container with every label, sets the nine variables and runs the ten files; run it as a CI job with a Postgres service on pull requests that touch `middleware/src/providers/**`, `middleware/src/lib/access/**`, `middleware/src/lib/interviews/**` or `schema/**`. Size M. Repo: other
- Ledger: new
- Verified: corrected. Ten jest files sit behind nine variables, about 100 tests. Three more opt-in Postgres files sit outside the middleware: `schema/test_migrate_postgres.py`, `schema/test_row_level_security_postgres.py` and `scripts/avatars/backfill-postgres.test.mjs` (12 tests). In all: 12 variables, 13 files, about 112 tests. The CI workflow has no database service.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-12: 240 Python tests, among them the row-level-security proof and the assessment agents' tenant guards, are outside CI
- Severity: major
- Kind: tests
- Where: `.github/workflows/ci.yml` (`agents` job), `schema/` (9 files, 120 tests), `agents/assessment-drafter` (7 files, 79), `agents/assessment-scorer` (2 files, 41)
- Evidence: READ. The `agents` job runs `python -m unittest discover` in four folders only: `agents/_shared`, `agents/tests`, `agents/devbox`, `agents/supervisor`. `git ls-files` lists 19 more `test_*.py` files elsewhere, including `agents/assessment-drafter/tests/test_tenant_guard.py`, `agents/assessment-scorer/tests/test_tenant_guard.py` and `schema/test_row_level_security.py`. Their run lines exist only in file headers and `pyproject.toml` comments (`../../.venv-synth/bin/python -m unittest discover`).
- Why: The CI job predates these folders. `infra/SECURITY-NOTES.md:105` cites `schema/test_row_level_security_postgres.py` as the proof of tenant isolation in the database; that file is also opt-in on a container (EH-11).
- Fix: Add unittest steps for `schema`, `agents/assessment-drafter` and `agents/assessment-scorer` to the `agents` job (the non-Postgres tests need only the already-installed requirements); the Postgres-gated files join the EH-11 job. Size S. Repo: other
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. The count of 240 is exact.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-13: CI runs no Playwright spec and no journey, and almost no page is touched by a unit test
- Severity: major
- Kind: tests
- Where: `.github/workflows/ci.yml`, `portal/package.json:17` (`test` is `node --test 'src/**/__tests__/*.test.ts(x)'`), `portal/playwright.config.ts:10`
- Evidence: READ. `grep -n 'journey\|playwright\|e2e' .github/workflows/ci.yml scripts/merge-check.sh` finds nothing; `portal/package.json` has no e2e script; the config's `baseURL` is `http://localhost:5183`, a developer's own server. There are 180 spec files in `portal/e2e` and 94 files in `scripts/journeys`. Of 399 page files, 2 are imported by a unit test and 3 share a name with one; the 177 tests under `pages/**/__tests__` are `.ts` tests of helper modules (9 of them call a render function, estimate).
- Why: Pages were built and checked by hand-run walks. A new engineer sees 180 specs and assumes CI covers them. A page can regress with every check green.
- Fix: A CI job that starts the mock middleware and the dev server on private ports and runs a small Playwright smoke subset (one spec per tenant), then grows from there. Size M for the smoke job, L for broad coverage. Repo: portal
- Ledger: new (CI-10 is only the Milo judge)
- Verified: confirmed by an independent re-read of the cited code. The "2 of 399 pages are imported by a unit test" figure was not re-counted.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-14: Redis and DynamoDB Local suites (about 30 tests, 11 files) are never enabled, though compose already starts both services
- Severity: minor
- Kind: tests
- Where: `docker-compose.yml:105` (`social-redis`), `docker-compose.yml:121` (`social-dynamodb`), `middleware/src/lib/__tests__/realtime-gateway-fanout.test.ts:30`, `replica-fleet.test.ts:22`, `call-features-cluster.integration.test.ts:27`
- Evidence: READ. `git grep -l -F GATEWAY_FANOUT_REDIS_URL` and the same for `CALL_FEATURE_CLUSTER_REDIS_URL`, `CALL_PAGE_TEST_REDIS_URL`, `REDIS_STORE_TEST_URL`, `PAGE_THREAD_TEST_DYNAMODB_ENDPOINT`, `SOCIAL_CHAT_DDB_IT` return only the test files. Only `scripts/loadtest/README.md:357-379` sets three of the eight variables.
- Why: These cover multi-replica behaviour that the in-memory defaults cannot show: gateway fan-out over Redis, durable huddle membership, lease and reaper election, notification store timeouts, migrations into DynamoDB. The services exist in the `social` compose profile but no test variable points at them.
- Fix: Put the variables, with compose's ports, in the same script as EH-11 and run it as part of that job or nightly. Size S once EH-11's script exists. Repo: other
- Ledger: new
- Verified: corrected, and lowered from major. Ten gate variables cover the 11 test files, and `scripts/loadtest/README.md:357-358,376-377` sets two of them; the rest appear only in the tests.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-15: pipeline-runtime main cannot compile its own tests against the distributed-core it pins
- Severity: minor
- Kind: broken
- Where: pipeline-runtime `package.json` (devDependency and peerDependency pin SHA 5ff83f5c), `test/durable/sqlite-store.test.ts:8`, `src/durable/sqlite-store.ts:19`
- Evidence: READ. `git -C pipeline-runtime grep -n "distributed-core/persistence/sqlite" main -- src test` gives `test/durable/sqlite-store.test.ts:8: import { openSqlite, type SqliteHandle } from 'distributed-core/persistence/sqlite'` and a comment ">= 0.52.0". `git -C distributed-core show 5ff83f5c:package.json | grep persistence/sqlite` prints nothing (0.51.2 has no such export); `git -C distributed-core show main:package.json | grep persistence/sqlite` shows the export at line 99 (0.52.0 only). The lockfile also resolves 5ff83f5c. The last CI run that executed, PR run 42531756698 on 2026-11-08: `gh run view 42531756698 -R connorhoehn/pipeline-runtime --log-failed | grep -m6 -i 'error\|fail'` gives "FAIL test/durable/sqlite-store.test.ts ... error TS2307: Cannot find module 'distributed-core/persistence/sqlite'". That branch is now merged (0 ahead of main).
- Why: the sqlite run store merged before the distributed-core pin moved to 0.52.0. The billing block (CI-1) has hidden it since 2026-11-11.
- Fix: bump the distributed-core pin to 0.52.0 in package.json and the lockfile, run the suite, then restore CI. Size S. Repo: pipeline-runtime
- Ledger: new (D-14 says no consumer needs the SQLite subpath; pipeline-runtime already does)
- Verified: confirmed by an independent re-read of the cited code. Lowered from major: it is another repository's CI, hidden today by the billing block.

#### EH-16: distributed-core CI runs Node 20 but the new sqlite subpath needs Node 22.13 or later
- Severity: minor
- Kind: broken
- Where: distributed-core `.github/workflows/ci.yml` (`node-version: '20'` at lines 50, 83, 116, 152), `package.json` engines `>=20`, `src/persistence/sqlite/openSqlite.ts:46`
- Evidence: READ. `gh run view 42530816122 -R connorhoehn/distributed-core --log-failed | grep -n 'SqliteUnavailableError'` gives "SqliteUnavailableError: distributed-core/persistence/sqlite needs Node >= 22.13.0 (built-in node:sqlite); this process runs Node 20.20.2" in `test/unit/persistence/sqlite/SqliteGraphStore.unit.test.ts` (job `test`, step `Run npm test`). `git -C distributed-core show main:.github/workflows/ci.yml | grep -n node-version` still lists `'20'`; a grep of the test file for skip guards found none. That PR merged and 0.52.0 was tagged; the main run on that commit (43115448283) and every later run died on billing.
- Why: the feature was merged on a red run and CI was never moved to a Node that has `node:sqlite`.
- Fix: run the test job on Node 22.13+ (keep 20 for the rest or drop it), or skip the sqlite suites below 22.13 and say so in engines. Size S. Repo: distributed-core
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. Lowered from major. Node 20 is set at nine places in that workflow, not four.

#### EH-17: realtime-examples CI fails in its Helm step on a version that cannot be downloaded
- Severity: minor
- Kind: broken
- Where: realtime-examples `.github/workflows/ci.yml:62-64`
- Evidence: READ. `git -C realtime-examples show main:.github/workflows/ci.yml | grep -n -A2 setup-helm` gives `azure/setup-helm@1a275c3... # v4.3.1` with `version: '3.14.x'`. The last run that executed (552765c, run 42525579409, 2026-11-08): `gh run view 42525579409 -R connorhoehn/realtime-examples --log-failed | grep -m3 'Failed to download'` gives "Failed to download Helm from location https://get.helm.sh/helm-v3.14.x-linux-amd64.tar.gz"; the same job had passed typecheck and "Tests: 4164 passed".
- Why: the action takes an exact version or `latest`, not a wildcard. On the last run that executed, the job `backend-tests` went red after its tests passed, so it would likely stay red after billing is restored. The repo has had no green run since 2026-04-21.
- Fix: pin a concrete Helm version (for example v3.14.4) and re-run. Size S. Repo: realtime-examples
- Ledger: new (CI-1 says "expect first-run failures to fix"; this is one)
- Verified: confirmed by an independent re-read of the cited code. Lowered from major.

#### EH-18: realtime-modules CI exceeds its 45 minute limit, and release 0.156.0 has no finished run
- Severity: major
- Kind: tests
- Where: realtime-modules `.github/workflows/ci.yml:19` (`timeout-minutes: 45`), step `Test` (line 74)
- Evidence: READ. `gh api repos/connorhoehn/realtime-modules/actions/runs/46112436887/jobs` gives job `ci` cancelled, started 05:31, step `Test` cancelled after 45 min; its log ends with "Terminate orphan process" at the 45 min mark, 232 `PASS` lines and no `FAIL`. Run 46104354008 also hit 45 min; 46109666057 ran 36 min and 46102338433 25 min before a newer push cancelled them. Earlier green runs took 30 min (2026-11-27) and 43 min (2026-11-19). The app pins 0.156.0.
- Why: the suite is growing past one runner's time budget; the portal fixed the same problem by sharding.
- Fix: shard the suite like the portal's middleware job, or raise the limit; then re-run 0.156.0. Size S. Repo: realtime-modules
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-19: ui-components has no test or lint gate in CI before it publishes
- Severity: major
- Kind: tests
- Where: ui-components `.github/workflows/publish.yml` (the only workflow)
- Evidence: READ. `gh workflow list -R connorhoehn/ui-components --all` gives only "Publish Package". The file triggers on `tags: ['v*']` and runs `npm ci`, `npm run build`, `npm publish`. `package.json` defines `"test": "vitest run"` and `"lint"` (link-sink check plus two `tsc` runs), neither used in Actions. Every run in the list is a tag run (v2.536.0 to v2.551.0).
- Why: the library every tenant installs is released on the strength of a local run; nothing runs on a push to main or on a pull request.
- Fix: add a workflow that runs lint and tests on push and pull request, and make the publish job depend on it. Size S. Repo: ui-components
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-20: floating Node and runner versions turn CI red with no code change; platform-api is red now
- Severity: minor
- Kind: broken
- Where: platform-api run 44626054707 (2026-11-19, e029313); `node-version: 22` and `runs-on: ubuntu-latest` in every workflow, including the app's `.github/workflows/ci.yml` (runs-on at lines 19, 79, 91, 111, 159; node-version at lines 56, 87, 104, 144)
- Evidence: READ. `gh run view 44626054707 -R connorhoehn/platform-api --log-failed | grep -m3 'error:'` gives "v8-isolate.h:1653:7: error: 'StackTrace' has not been declared" under `gyp ERR! build error` for `node_modules/lz4` ("npm error git dep preparation failed", dependency distributed-core, fetched over SSH from GitHub). That run used Node 22.23.5 (`Found in cache @ .../node/22.23.5`); the green run before it (44241683278, 2026-11-18) used 22.23.4, both on image ubuntu-26.04. The repository has not been pushed since, so it was never re-run. A realtime-modules log also warns that `actions/checkout` and `actions/setup-node` (pinned at v4.4.0) target the deprecated Node 20 runtime.
- Why: a native addon is compiled from source on every install through a git dependency, and the floating Node patch version changed under it.
- Fix: pin Node to a patch version (and the runner image) and bump it deliberately; install the git dependencies with `--ignore-scripts` or ship them prebuilt; re-run platform-api. Size S. Repo: platform-api (then agent-portal and the others)
- Ledger: already rows CI-6 and CI-12
- Verified: confirmed by an independent re-read of the cited code. Lowered from major, and not new: ledger rows CI-6 and CI-12 already cover it.

#### EH-21: The lab cloud account id sits in tracked files outside `infra/`
- Severity: minor
- Kind: trust
- Where: 13 tracked files outside `infra/` (58 lines): mock data, seed SQL, a configuration comment, image-build scripts and their tests. The locations have been given to the owner.
- Evidence: READ. Counted by script without printing the value, and re-counted independently. Besides the id itself, mock answers and seed rows spell out resource names built from it (a documents bucket, a login domain, cluster and role names), which match the names the infrastructure code gives the deployed resources. Commits on 5, 9 and 17 November added or removed these outside `infra/`. Two other seed rows already use invented ids.
- Why: demo data and tests were written against the live lab account. An earlier audit said the ids were all under `infra/`, so ledger row P-9 and the 28 November decision covered `infra/` only.
- Fix: use the cloud vendor's documentation placeholder id in mock data, seed SQL, tests and documents; keep a placeholder as the image scripts' dry-run default; load the forbidden id for the deny-list check from untracked configuration. Size M. Repo: middleware and other (schema, scripts, docs)
- Ledger: new (P-9 counts `infra/` files only)
- Verified: confirmed by an independent re-read of the cited code. The counts reproduce exactly. Lowered from major: the same id is already public in `infra/` under the 28 November decision.
- Fixed: 1 December, `29b5f3380`. The recording's user id and speech are redacted, the account ids outside infra are placeholders, and a check in CI keeps them out; the seed uses the in-month rule.

#### EH-22: A voice provider's account user id is left unredacted in a tracked recording of API events
- Severity: major
- Kind: trust
- Where: one tracked recording of provider API sessions under `docs/`, 51 lines. The location has been given to the owner.
- Evidence: READ. A search for the provider's user-id field finds one distinct account user identifier on 51 lines, echoed in the provider's events from five probe runs; 12 earlier lines in the same file carry the field already redacted. It is an identifier, not a credential. Counted by script without printing the value, and re-counted independently.
- Why: the redaction covered the first runs; later runs were appended without it, and a hygiene pass on 9 November scrubbed other ids in the file but not this field.
- Fix: redact the field on every line, and make the recorder redact by default. Size S. Repo: other (docs; the recorder in middleware)
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. Redacting fixes the current tree only; the identifier stays in public history under the decision not to rewrite it.
- Fixed: 1 December, `29b5f3380`. The recording's user id and speech are redacted, the account ids outside infra are placeholders, and a check in CI keeps them out; the seed uses the in-month rule.

#### EH-23: Commit metadata on the public main branch carries addresses other than the noreply address
- Severity: major
- Kind: trust
- Where: commit metadata on the public main branch.
- Evidence: READ. Author and committer addresses were classified by kind without printing any: most commits carry the known local-hostname address or a noreply address; several hundred carry an address on an employer domain (14 of them in November, the latest on the 17th, after the 9 November hygiene pass); a few hundred carry two further machine hostnames; one carries a public mail provider. The exact counts and date ranges have been given to the owner.
- Why: a work-configured git identity and other machines committed before the noreply address was set, and at least one machine or sandbox was still misconfigured in mid-November.
- Fix: history stays by decision, so confirm that every machine and agent sandbox that commits uses the noreply address; turn on the hosting account's block on pushes that expose a private address; and add to the history decision that the history carries an employer address, which the 28 November decision did not weigh. Size S. Repo: other (git configuration, hosting settings)
- Ledger: new (P-9 knows only the local-hostname address)
- Verified: corrected. The counts reproduce; the hostname commits come from two further machines, not one.

#### EH-24: Vendored tarballs are most of the clone and add about 240 MB a month
- Severity: minor
- Kind: consistency
- Where: portal/vendor/ (also middleware/vendor/, infra/vendor/)
- Evidence: READ. `git rev-list --objects HEAD | git cat-file --batch-check` summed by extension: history reachable from HEAD is about 817 MB packed against a 75 MB tree. `.tgz` blobs are 474 MB of it (169 versions: 130 of ui-components under the old and new scopes, 34 of realtime-modules); the 15 largest blobs are all ui-components tarballs of 3.8 to 4.0 MB, 14 of them no longer in HEAD. `git log --since=2026-11-01 --diff-filter=A -- '*.tgz'`: 73 tarballs (241 MB) added in November. Journey screenshots removed from HEAD add another 294 MB. `git count-objects -vH`: the local pack is 810 MiB.
- Why: the vendored-tarball install route (P-10) commits every release instead of publishing it, and compressed tarballs do not delta-compress.
- Fix: publish releases to the package registry (CI already references GitHub Packages) or move portal/vendor/ to Git LFS, and stop committing tarballs; the existing history stays without a rewrite, so meanwhile point new engineers at `git clone --filter=blob:none`. Size M. Repo: portal (and the libraries' release scripts)
- Ledger: new (P-10 records the install route, not its size)
- Verified: corrected, and lowered from major. The sizes are MiB (817 reachable, 474 of tarballs, 294 of images, an 810 MiB pack). The 169 tarballs are 130 of ui-components, 36 of realtime-modules and 3 others; 75 were added in November.

#### EH-25: The Pipelines runbook candidates have no table: every environment reads the seed
- Severity: minor
- Kind: mock-only
- Where: `middleware/src/providers/promotions.ts:1-4`, read by `middleware/src/providers/pipeline-definitions.ts:204`
- Evidence: READ. The file's own header: "There is no Aurora table behind them; every environment reads the fixture."
- Why: candidates are a fixed seeded set, with only the dry-run verdict resolved from real runs.
- Fix: a table for candidates and their observations, or say on the page that these are examples. Size M. Repo: middleware
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-26: The search index is one memory copy per process when deployed
- Severity: minor
- Kind: missing
- Where: `middleware/src/lib/search-index/registry.ts:35-39`
- Evidence: READ. The store is `kv` only when `SEARCH_INDEX_STORE`, `SEARCH_INDEX_DYNAMODB_ENDPOINT` or `SEARCH_INDEX_TABLE` is set; none appears under `infra/` or `k8s/`.
- Why: the durable index was built for the local stack and has no table in the deploy code.
- Fix: add the table and variable to the middleware stack when a second task is added (ledger P-6 is that decision). Size S. Repo: infra
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-27: A real trace has no spans
- Severity: minor
- Kind: missing
- Where: `middleware/src/providers/cloudwatch.ts:273`, `:331`
- Evidence: READ. `spans: [], // TODO: flatten segments + subsegments into TraceSpan[]`.
- Why: the mapping was left for "once real traces flow in".
- Fix: map segments to spans, or hide the span view outside the mock. Size M. Repo: middleware
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-28: Guardrail content policy can be read but not changed
- Severity: minor
- Kind: missing
- Where: `portal/src/pages/capabilities/GuardrailsPage.tsx:272-276`
- Evidence: READ. `TODO(backend): no PATCH route exists for content-policy categories`, and the section's description is "View-only. Mutation API not yet available."
- Why: the server route was never added.
- Fix: add the route, or remove "not yet available" and say who changes it and where. Size M. Repo: middleware, portal
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-29: The voice navigator is off in any production build
- Severity: minor
- Kind: missing
- Where: `portal/src/lib/features.ts` (`voiceNavigatorEnabled`)
- Evidence: READ. With `VITE_VOICE_NAVIGATOR` unset the function returns `env.DEV === true`. `git grep -l VOICE_NAVIGATOR -- infra/lib docker-compose.yml` finds nothing. Not checked: an environment file used by the deploy machine's portal build.
- Why: the flag was made dev-only while the feature was new.
- Fix: set the variable in the portal's build for the deployed site, or write down that the dock is local-only. Size S. Repo: infra
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-30: The first `npm install` needs a native toolchain the README does not list
- Severity: minor
- Kind: docs
- Where: `README.md:9-11`; `middleware/package.json:63`
- Evidence: READ. `git show <pinned sha>:package.json` in the sibling distributed-core repository: `prepare: test -f dist/index.js || npm run build` and devDependency `lz4` ^0.6.5, which its lock marks `hasInstallScript` (a node-gyp build). npm installs a git dependency's devDependencies before running its `prepare` script, so every `npm install` in `portal/` and `middleware/` compiles `lz4`. Ledger CI-12 saw the portal's `npm ci` die "compiling a native module inside a git dependency".
- Why: the two private libraries are installed from git source, not from a registry or a tarball.
- Fix: add "a C/C++ toolchain and Python 3 (Xcode command line tools, or build-essential)" to the prerequisites; better, vendor service-runtime and distributed-core as tarballs like the other four, which also removes the SSH requirement. Size S. Repo: other (README), or the two libraries
- Ledger: new (the CI failure is CI-6 and CI-12; the missing prerequisite is not)
- Verified: confirmed by an independent re-read of the cited code.

#### EH-31: `docker compose up` cannot build the middleware or portal image from a fresh clone
- Severity: minor
- Kind: missing
- Where: `docker-compose.yml:49,79`
- Evidence: READ. Both services set `additional_contexts: locked_libraries: ./.docker-libraries`, a gitignored folder (`.gitignore:34`) produced only by `scripts/docker/prepare-libraries.mjs:10`. No README mentions it. The middleware service also mounts `middleware/.env.aws` and `~/.aws` (`docker-compose.yml:56-57`). Not run.
- Why: the locked-install build was added for the cloud image and the compose file adopted it.
- Fix: one sentence in the README (or a compose `x-` note) naming `node scripts/docker/prepare-libraries.mjs` before `docker compose up`, and drop or guard the `.env.aws` mount. Size S. Repo: other (README and compose)
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-32: Copying `portal/.env.example` as instructed breaks realtime in the mock stack
- Severity: minor
- Kind: broken
- Where: `portal/.env.example:2,9-13`
- Evidence: READ. The file says "Copy to `.env.local`" and sets `VITE_GATEWAY_URL=http://localhost:8080`; the portal treats that variable as an override that wins over the middleware's own `gatewayUrl` (`portal/src/components/OptionalGatewayProvider.ts:132`). Under `dev:mock` the middleware hosts the gateway itself at `/ws` (`middleware/src/lib/realtime-gateway.ts:99`; `middleware/src/lib/gateway/auth.ts:37-42`). The file also cites the deleted `docs/meeting-rooms-app-goal.md`. Effect inferred, not run.
- Why: the example predates the in-process gateway.
- Fix: comment the line out and say an unset value is correct for `dev:mock`. Size S. Repo: portal
- Ledger: new
- Verified: corrected (read, not run). Under plain `dev:mock` the realtime token carries no `gatewayUrl` (`REALTIME_GATEWAY_URL` is unset in `middleware/package.json:10`; `middleware/src/routes/session.ts:216-223`), so the portal is already offline there and the copied value only swaps that for a socket retrying port 8080. The value that works is the middleware's own address (`scripts/journeys/run-demo-moments.mjs:96`), so the fix is to make that the default, not to leave it unset.

#### EH-33: Running against a deployed environment needs a generated `.env.aws` that no document mentions
- Severity: minor
- Kind: docs
- Where: `middleware/src/config.ts:7-52`; `schema/dump-stack-outputs.sh:2-9`
- Evidence: READ. `npm run dev` (not `dev:mock`) loads `middleware/.env.aws`. Its generator, `schema/dump-stack-outputs.sh`, is named in no README or document (`git grep -l dump-stack-outputs` lists only code). The config comment still says the capability ids are described in "CLAUDE.md", which was removed. The script pulls outputs from `OrgIQ-*` stacks; whether it follows a different `stackPrefix` from `infra/environments/*.json` was not checked.
- Why: the procedure lived in CLAUDE.md.
- Fix: one paragraph in the README or `infra/README.md`. Size S. Repo: other (README)
- Ledger: new
- Verified: corrected on a detail. `docs/next-steps.md:154` does name the file, in a security note, but nothing says how to generate it; the script hard-codes the `OrgIQ` prefix (`schema/dump-stack-outputs.sh:25`) and ignores `stackPrefix`, which agrees with the only environment today (`infra/environments/lab.json:6`).
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-34: The README's map of documents calls the deck builder unbuilt and omits five documents
- Severity: minor
- Kind: docs
- Where: `README.md:120,130`
- Evidence: READ. See the "Documents that mislead" table: the deck plan row says "Plan; nothing built"; four deck reports and the Film 8 report are not in the map; Film 8 is described as an earlier take.
- Why: the map was written before the deck work and Film 8 landed.
- Fix: update the two rows and add the five documents. Size S. Repo: other (README)
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-35: Most of the middleware's configuration is documented nowhere
- Severity: minor
- Kind: docs
- Where: `middleware/src` (287 variable names); `middleware/.env.example` (25 entries)
- Evidence: READ. Extracted every name read through `process.env`, `env[...]` and the `env()`/`flag()` helpers in non-test files: 287 names; 240 appear in no README, example file or the `dev:mock` script. Largest groups: `MOCK_*` 13, `REALTIME_*` 12, `MICROVM_*` 10, `DEVBOX_*` 10, `MILO_*` 9, `DOCUMENT_*` 9, `WORK_*` 8, `SOCIAL_*` 8. A search of `throw` messages found two that fire when a variable is unset (`WORKLOAD_IDENTITY_ARN` in `middleware/src/providers/connected-sources.ts:49`; `SERVICE_AUTH_SECRET` in `middleware/src/lib/interviews/retention/erasers.ts:113`), both at use, not at start; the start-up gate is the documented `INSECURE_DEV_MODE` rule, and `dev:mock` satisfies it.
- Why: settings were added with each feature; the example file covers only security and money.
- Fix: generate a reference table of variables (name, default, owner module) from the code, the way the voice inventory is generated. Size M. Repo: middleware
- Ledger: new
- Verified: corrected. A re-count gives 266 names by the stated method and about 300 with the other reader helpers, of which 229 and about 252 are undocumented, so the share (about 85%) holds. At least ten throws name an unset variable, not two, and start-up has a second, undocumented gate, the runtime profile (`middleware/src/index.ts:236-244`).
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-36: `k8s/` is not a deploy path
- Severity: minor
- Kind: missing
- Where: `k8s/crds/middleware-workload.yaml:8-38`
- Evidence: READ. Four custom resources for the distributed-core operator (dormant per ledger D-15). The middleware workload sets 8 environment entries and no database, bucket, Cognito or table; its image is a `:dev` placeholder that says "manual push needed (see docs/deploy-via-operator.md)", a deleted guide. Yet `infra/lib/middleware-service-stack.ts:79-84` says the cloud websocket gateway "is a separate service deployed on Kubernetes".
- Why: the operator path was explored and parked.
- Fix: mark `k8s/` as an unfinished sketch in a README there, or delete it; say where the cloud gateway's manifests live (realtime-examples' Helm chart, inferred). Size S. Repo: other
- Ledger: P-7 covers the `REPLACE_ME` values only; the rest is new
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-37: `SECURITY.md` says the project is deployed nowhere and that the flag stops start-up
- Severity: minor
- Kind: trust
- Where: `SECURITY.md:3-8`
- Evidence: READ. See the "Documents that mislead" table (P-1 and P-4 record deploys; the middleware ignores the flag in production rather than refusing to start).
- Fix: "A lab environment is deployed from another machine; no production instance exists", and "ignored in production". Size S. Repo: other
- Ledger: new (P-1 is the deploy state itself)
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### EH-38: 41 routed pages have no unit test, spec or journey that names them, and the access tenant has one behaviour spec
- Severity: minor
- Kind: tests
- Where: `portal/src/pages/observability/` (16 of 24 pages), `portal/src/pages/ingest/` (5 of 6), `portal/src/pages/admin/` (4 of 6), `portal/src/pages/access/` (12 pages)
- Evidence: READ. A mapping script over `portal/src/App.tsx` routes, `portal/e2e` and `scripts/journeys` found 41 route pages with nothing and 38 that appear only in `portal/e2e/route-inventory.ts`, `ui-dom-audit.*` files or by name. For access, 11 of 12 pages appear only in those inventory and layout-audit files; the one behaviour hit is `portal/e2e/composer-focus-surface.spec.ts`. No journey script covers access (`scripts/journeys` mentions it only in tool tests and `voice-coverage.mjs`).
- Why: Admin and observability pages were reviewed by layout audit, not by use. The access tenant (requests, approvals, provisioning) is the newest and has the thinnest walk coverage.
- Fix: One walk per tenant for access, and one walk for the observability and ingest admin areas that loads each page and checks one fact. Size M. Repo: portal
- Ledger: new
- Verified: corrected. The access claim holds, but `portal/e2e/audit.spec.ts:31-49,61` walks 18 observability routes by composing the address from a path list, `portal/e2e/observability.spec.ts:83,104,151` opens the harness home and a run detail, and `portal/e2e/calibration-editor.spec.ts:4` opens calibration. So 13 of the 15 observability pages listed as having nothing are visited, and the total with nothing is about 27, not 41. None of these specs runs in CI.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-39: The only tests that render page components live in `portal/checks/` and nothing runs them
- Severity: minor
- Kind: tests
- Where: `portal/checks/initiative-stack.test.tsx:1`, `initiative-work-table.test.tsx`, `local-compute-configuration.test.tsx`, `stacked-catalog.test.tsx` (237 lines), `portal/eslint.config.js:31`
- Evidence: READ. `npm test` globs `src/**/__tests__/*.test.ts(x)`; no CI step, script or document names `portal/checks` (grep finds only the eslint ignore). The first line of each file is a manual `node --import ... --test checks/<file>` line. They call `renderToStaticMarkup` on `InitiativesExplorer` and neighbours.
- Why: They were written outside the test glob and never moved. ESLint ignores the folder too.
- Fix: Move them under `portal/src/**/__tests__/` (or add `checks/*.test.tsx` to the glob) and run the four once to see which still pass. Size S. Repo: portal
- Ledger: new
- Verified: corrected. Nothing runs the four files, but they are not the only tests that render pages: `portal/src/components/decks/__tests__/noModals.test.ts:24-36` renders four routed deck pages under `npm test`.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-40: 24 script-side test files are not run by CI
- Severity: minor
- Kind: tests
- Where: `scripts/lib` (5), `scripts/docker/tests` (5), `scripts/journeys/tests` (4), `scripts/tenant-manifest.test.mjs`, `scripts/audit-ui-inheritance.test.cjs`, `scripts/milo-judge/judge.test.mts`, `scripts/voice-harness/gate.test.mts`, `scripts/loadtest`, `scripts/avatars/backfill-postgres.test.mjs`
- Evidence: READ. `git ls-files scripts tools | grep -E '\.test\.(mjs|mts|cjs|ts)$|/tests/'` lists 24; `ci.yml` runs only `check-story.mjs`, `check-links.mjs` and the voice inventory from `scripts/`.
- Why: Only `middleware/package.json` has script entries for two of them (`milo-judge:test`, `voice-gate:scripted`). `scripts/tenant-manifest.test.mjs` guards the tenant manifest generator and `scripts/docker/tests/portal-publish.test.mjs` guards the publish path.
- Fix: One CI step: `node --test` over `scripts/**/*.test.*` (the `.mts` ones need `tsx`). Size S. Repo: other
- Ledger: new (CI-10 covers only the Milo judge)
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-41: Tenant search for assessment, pipelines and access, and three Milo meeting routes, are never requested by a middleware test
- Severity: minor
- Kind: tests
- Where: `middleware/src/routes/tenant-search.ts:16,26` (mounted at `middleware/src/index.ts:359,372,417,421`), `middleware/src/routes/meeting-assistant.ts:659,722,750`, `middleware/src/routes/meeting-assistant-dev.ts:211,224`
- Evidence: READ. `git grep -l -F` over `middleware/src/**/__tests__` for `api/assessment/search`, `/extend`, `/turns`, `typed-message`, `assistant-say` returns 0 files. `api/social/search` appears once (`communication-plane-authority.test.ts`). The search routes validate `q` (500 characters) and `limit` (1 to 50) and sit behind a different gate per tenant.
- Why: The library under them (`searchTenant`, `answerTenant`) has tests; the router's validation and its per-tenant gate do not. `/extend` is the "extend Milo's time, once per request, up to a hard maximum" limit.
- Fix: One route test per file: a wrong-tenant session gets 403 on each search mount, the 400 cases, and one `/extend` call past the maximum. Size S. Repo: middleware
- Ledger: new (`milo-intro` alone is C-23)
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-42: The journey runner has nothing to walk, and script output folders are not ignored
- Severity: minor
- Kind: docs
- Where: `scripts/journeys/maps.mjs:10,174`, `scripts/journeys/run-maps.mjs:273-284`, `.gitignore:55`
- Evidence: READ. `docs/journeys/` does not exist. `maps.mjs:174` returns an empty list when it is missing; `run-maps.mjs coverage --check` then reports the missing `docs/journeys/coverage.md` as stale. `.gitignore:55` ignores `docs/journeys/contracts/.partial/`, a folder that is gone. `git check-ignore` reports `docs/audit-loop/`, `docs/demo-content/` and `docs/journeys/coverage.md` as not ignored. `scripts/README.md` records this state but `docs/ledger.md` does not.
- Why: The 5 November clean-up removed the map and log trees but kept the runner (a deliberate choice recorded in `scripts/README.md`), and there is no ledger row to say the maps are owed.
- Fix: Add a ledger row (owed: maps for the tenants, or delete the runner), drop the stale ignore line and ignore the folders the scripts write to. Size S. Repo: other
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-43: 12 bare `test.skip()` calls with no reason let a green e2e run mean nothing was checked
- Severity: minor
- Kind: tests
- Where: `portal/e2e/audit.spec.ts:93,98`, `portal/e2e/observability.spec.ts:150,166,223,226`, `portal/e2e/prompts.spec.ts:61,74,92,113,135`
- Evidence: READ. `git grep -n -E 'test\.skip\(\)' -- portal/e2e` lists them; each follows a check such as `rows.length === 0` or `!res.ok()`.
- Why: A missing seed or a failing endpoint reads as a skip, not a failure, so the run reports no problem. Playwright prints the skip but not why.
- Fix: Give each a reason string, and fail (not skip) when the endpoint returns an error instead of rows. Size S. Repo: portal
- Ledger: new
- Verified: corrected. 11 calls, not 12: `portal/e2e/observability.spec.ts:194` is a comment.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-44: the local merge check and CI each skip checks the other runs
- Severity: minor
- Kind: consistency
- Where: `scripts/merge-check.sh`, `.github/workflows/ci.yml`
- Evidence: READ. merge-check.sh runs typecheck, snapshot recapture, voice inventory, portal tests and the middleware suite (lines 35-83) and never calls the doc-link check, the demo story check, the bundle guard, the loopback guard, infra tests or the Python agent tests, all of which ci.yml runs (lines 62-70, 90-109, 154-184). CI has no equivalent of the snapshot recapture (lines 39-65). The script's header names "ledger row CI-11", which the ledger no longer has, and its step numbers skip 2 (the header lists "2. the portal's tests", the body labels it 4b).
- Why: a package can pass the merge check and still go red on push.
- Fix: add the CI-only checks to a `--full` mode of merge-check, or document the gap in its header. Size S. Repo: agent-portal
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-45: the validators and audits under scripts/ are all manual, and two references point at nothing
- Severity: minor
- Kind: tests
- Where: `scripts/validate-*.sh` (11), `scripts/check-search-writers.mjs`, `scripts/check-tenant-manifest.mjs`, `scripts/audit-ui-dom.cjs`
- Evidence: READ. `grep -c` of each script name in ci.yml and merge-check.sh returns 0 for all of them. `node scripts/check-search-writers.mjs` prints "search writers: 41 hooked, 22 exempt, 9 failing" and exits 1 today. `middleware/src/lib/search-index/writes.ts:11` says the check is "run by scripts/validate-user-search.sh", a file that does not exist; `scripts/validate-newsroom-removal.sh` still judges a tenant removed on 2026-09-05.
- Why: the judges were written as goals, never wired into a gate, so they drift (CI-8, CI-9).
- Fix: pick the ones that still matter, wire them into CI at their current counts, delete the rest and the dead comment. Size M. Repo: agent-portal
- Ledger: already rows CI-8 and CI-9 (adds the full list, the dead reference and the stale newsroom judge)
- Verified: confirmed by an independent re-read of the cited code. The "41 hooked, 22 exempt" line was not re-run.
- Fixed: 2 Dec 2026, `3bf3872fe`. scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.

#### EH-46: stale branches and one stale pull request across the dependency repositories
- Severity: polish
- Kind: consistency
- Where: ui-components (14 remote branches), realtime-modules (PR #1), service-runtime `release/v0.2.5`, pipeline-runtime and distributed-core merged branches
- Evidence: READ. `gh api repos/connorhoehn/ui-components/compare/main...<branch>` gives behind 108 to 146 for all 14, and ahead 1 to 3 for `feat/2.515.7-narrow-header`, `feat/2.515.9-studio-gaps`, `feat/2.515.12-audit-scale`, `feat/2.516.1-audit-gaps`, `feat/2.516.2-audit-gaps`, `feat/2.520.1-record-fits`, `release/2.520.0`. `gh pr list -R connorhoehn/realtime-modules --state open` gives "1 | 2026-11-08 | feat/local-graph-notify | Local notifications and the subject-scoped work graph (0.147.0)", while main is 0.156.0. pipeline-runtime `feat/sqlite-run-store`, `studio/compile-fanout` and the app's `infra-interviews-milo-cloud` are 0 ahead.
- Why: nobody deletes a branch after a release; the ahead-by-one branches may be squash-merged and may hold nothing, which I did not check.
- Fix: delete the merged ones; for the 7 ahead branches compare content with main first. Size S. Repo: ui-components, realtime-modules, pipeline-runtime, service-runtime
- Ledger: new (B-6 lists other leftovers)
- Verified: confirmed by an independent re-read of the cited code.

#### EH-47: old stash commits are published as `recovery/` tags, two of them in public repositories
- Severity: minor
- Kind: trust
- Where: GitHub tags in platform-api (4, public), ui-components (5, public), message-queue (2, private), all `recovery/2026-10-12/stash-*`
- Evidence: READ. `gh api repos/connorhoehn/platform-api/git/matching-refs/tags --jq '.[].ref'` lists `refs/tags/recovery/2026-10-12/stash-0-5e67a7d1` to `stash-3-d54c2bd3`; `git -C platform-api show --stat --format=%s recovery/2026-10-12/stash-1-7389d380` gives "On main: ec-refactor WIP". The dates inside are 2026-05-14 to 2026-09-23. The same query for ui-components returns 5 and for message-queue 2.
- Why: stashes were archived as tags and pushed, which the owner's merge-or-delete rule rules out, and public WIP code is readable by anyone. I did not read the diffs for secrets.
- Fix: scan the 9 commits for anything sensitive, then delete the tags locally and on GitHub. Size S. Repo: platform-api, ui-components, message-queue
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-48: nothing gates main: no branch protection and no pull-request runs
- Severity: minor
- Kind: trust
- Where: GitHub settings of agent-portal, ui-components, realtime-modules, platform-api, event-catalog; `.github/workflows/ci.yml:3-6`
- Evidence: READ. `gh api repos/connorhoehn/<repo>/branches/main/protection` answers "Branch not protected" for all five public repositories. `gh run list -R connorhoehn/agent-portal -L 200 --json event` gives push=200 and no pull_request, although ci.yml triggers on both.
- Why: every change lands on main first, so CI is an alarm, not a gate; run 46113301384 (7c8df24) reported red on main about 35 minutes after the push.
- Fix: decide whether that is intended; if not, protect main and require the CI checks. Size S. Repo: agent-portal and the public dependency repositories
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-49: live-video-streaming has seven unreviewed Dependabot pull requests and a Dependabot job that fails weekly
- Severity: minor
- Kind: broken
- Where: live-video-streaming, Dependabot workflow runs and open pull requests
- Evidence: READ. `gh pr list -R connorhoehn/live-video-streaming --state open` lists 7 (PR 1 to 12, opened 2026-11-10 to 2026-11-24) including "Bump typescript from 5.9.3 to 7.0.2 in /ui" and "Bump actions/checkout from 4.4.0 to 7.0.1". `gh run view 45433074578 -R connorhoehn/live-video-streaming --log | grep -m2 -i error` gives "Dependabot was unable to retrieve job credentials ... 422 ... Secret Not Found ... GH_PACKAGES_TOKEN" (the same job failed on 2026-11-17).
- Why: the secret exists for Actions but not as a Dependabot secret, and Actions is off so no pull request can be checked.
- Fix: add the Dependabot secret or drop the root npm entry; close or merge the seven pull requests once CI runs. Size S. Repo: live-video-streaming
- Ledger: new (D-10 only says Actions is disabled)
- Verified: confirmed by an independent re-read of the cited code.

#### EH-50: release tags lag package.json or use another scheme in seven repositories
- Severity: minor
- Kind: consistency
- Where: event-catalog, message-queue, managed-nosql-store, service-runtime, distributed-core, realtime-examples, live-video-streaming
- Evidence: READ. `git -C <repo> tag --sort=-creatordate | head -3` against `git -C <repo> show main:package.json | grep version`: event-catalog 0.10.8 vs v0.10.0; message-queue 0.7.0 vs v0.6.1; managed-nosql-store 0.13.2 vs v0.12.0; service-runtime 0.8.0 tagged but 0.7.x not; distributed-core 0.52.0 tagged but 0.51.x not; realtime-examples 0.2.14 vs v4.1.0; live-video-streaming 2.0.4 vs v27. event-catalog's CHANGELOG lists 0.10.3 before 0.10.4 at the top.
- Why: consumers pin SHAs, so nothing breaks, but "which release is this SHA" needs `git show <sha>:package.json`, and the newest tag is not the newest release.
- Fix: tag each shipped version (including the pinned SHAs) and keep CHANGELOGs newest-first. Size S. Repo: the seven repositories
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-51: four more one-off middleware test failures on main in three days
- Severity: minor
- Kind: tests
- Where: agent-portal runs 45912345347, 45918896745, 46063348669, 46113301384
- Evidence: READ. `gh run view <id> --log-failed | grep -m2 'FAIL '` gives `demo-director.test.ts` (shard 2, "tells the whole story through the governed pipeline"), `local-compute-routes.test.ts` and `milo-writer.test.ts` (shard 1), and `social-deck.test.ts` ("Exceeded timeout of 5000 ms for a test", shard 1). Three of the four red runs were followed directly by a green run; 45912345347 was followed by another red one (its failing tests were not read: it failed shards 2 and 3 and the voice-inventory job). 4 of the 30 newest main runs are red, 6 cancelled.
- Why: timing-sensitive tests under three-worker load; I did not reproduce any of them.
- Fix: quarantine or stabilise by name once a second sighting repeats. Size S. Repo: agent-portal
- Ledger: already row CI-12 (these are new sightings)
- Verified: corrected. Three runs are one-off sightings as described, but run 45912345347 failed the route snapshot, the write snapshot, the authority-invalidation coverage, the interviews schema-shape parity and the voice inventory, which looks like a route added without a recapture, not a timing flake.

#### EH-52: A capture of live voice sessions is tracked in the public repository
- Severity: minor
- Kind: trust
- Where: `docs/voice/live-events.jsonl`; `docs/voice/replay.md:3`; `portal/src/lib/voice/__tests__/fixtures/real-sessions.json`
- Evidence: READ. The event log has 5,062 records of 48 kinds, added on 7 November; six carry what was said to the navigator and six what it answered, and two service hostnames appear. No credential-shaped string, no header other than the content type and no audio is in it. `docs/voice/replay.md:3` says the replay fixture is built from "the owner's real voice sessions"; that fixture holds no transcript field.
- Why: kept as evidence for the voice design and as the replay suite's input.
- Fix: say in `docs/voice/replay.md` that the capture was reviewed and holds only test speech, or swap the twelve spoken lines for scripted ones. Size S. Repo: other
- Ledger: new
- Verified: corrected. The record, kind, header, audio and credential facts hold, but 110 records carry fragments of what was said (about 480 words) and 352 carry fragments of the answers (about 1,500 words) across 13 sessions, not six and six, so swapping twelve spoken lines understates the fix.

#### EH-53: A helper script hard-codes the owner's home directory
- Severity: minor
- Kind: trust
- Where: middleware/test-support/bff-cluster-containers.py:39
- Evidence: READ. `git grep -n` for the owner's home path: one hit in HEAD. The helper recognises its own ssh listener by the full path of a container VM's key under that home directory, so it only works on that one machine. Added in 364aa4f00 (10 Oct).
- Why: written on and for the owner's machine.
- Fix: build the path from the home directory at run time, or match on the socket path alone. Size S. Repo: middleware
- Ledger: new (P-9 knows only the deleted spec)
- Verified: confirmed by an independent re-read of the cited code.

#### EH-54: The owner's name and machine hostname are used as demo and fixture data
- Severity: minor
- Kind: trust
- Where: portal/prototypes/active-now/ChatPane.tsx:83 (also :89, :90, :92, :94, :95), portal/prototypes/active-now/SocialRail.tsx:6, :35, portal/prototypes/active-now/App.tsx:21 (17 hits), middleware/src/providers/__tests__/graph-proposals.test.ts:40, :58, :80, middleware/src/work-graph/__tests__/mapLocalCompute.test.ts:23, :64, middleware/src/mock/__tests__/local-compute-fixtures.test.ts:242, portal/src/pages/local-compute/nodeLogLines.ts:6, portal/src/pages/local-compute/__tests__/nodeLogLines.test.ts:11, schema/local_compute_schema.sql:21, portal/src/components/compute/__tests__/localMachines.test.ts:16, middleware/src/mock/github.ts (one line), docs/ledger.md:213
- Evidence: READ. `git grep -n -i` for the owner's first and last name, leaving out package scopes and repository URLs: 193 hits. Beyond the handle in seeded repository names, the full name is the chat author and DM peer in the active-now prototype, the first name is a reviewer, a machine label and a laptop label in tests and a schema comment, and one fixture label equals the owner's real machine hostname (the one in commit metadata).
- Why: prototypes and tests were written with the author as the sample user.
- Fix: use names from the mock cast (middleware/src/mock/people.ts) and a generic machine label. Size S. Repo: portal and middleware
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. The count of 193 depends on the exclusions; a re-count gives 114 to 268.

#### EH-55: The employer's name appears in docs, a fixture and the pin regexes
- Severity: minor
- Kind: trust
- Where: docs/next-steps.md:15, :460; docs/repo-consolidation.md:13, :20, :116 (5 lines from :3); docs/ux-audit-ai-3d-storymaker-2026-11-08.md:22, :84, :135; middleware/src/mock/__tests__/fixtures/initiative-deck-archive.json:75; scripts/docker/prepare-libraries.mjs:37, :54, :91
- Evidence: READ. `git grep -n -I -i -c` for the employer's name: 14 lines in 5 files. They are prose about the old remote at the employer, and the old GitHub handle and npm scope (which embed the name) in an audit doc, a deck fixture and the regexes that match library pins.
- Why: the repositories moved off an employer-linked account on 8 November; the old name survives in history notes and backward-compatible regexes.
- Fix: write "the old remote" in prose; drop the old-handle alternative from the regexes once no lockfile resolves through it; rename the fixture's repository. Size S. Repo: other (docs, scripts) and middleware
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-56: The ignore rules miss common secret, state and output files
- Severity: minor
- Kind: missing
- Where: .gitignore:12 to :14 (environment rules), .gitignore:16, portal/.gitignore
- Evidence: READ. `git check-ignore --no-index` on sample paths. Not ignored: `.env.local`, `.env.production`, `middleware/.env.local`, `middleware/.env.lab`, `infra/.env.lab`, `portal/.env.production`, `*.pem`, `*.key`, `credentials.json`, `*.tfstate`, `coverage/`, `*.tsbuildinfo`, `*.log` (only infra deploy and destroy logs are), `npm-debug.log`, a root `.vite/`, `portal/e2e/_tmp/` (where the P-9 stray spec lived), `portal/qa/`, screenshots under docs/. Ignored: `.env` at any level, `.env.aws`, `.env.social`, `.env.tilt.local`, `portal/.env.local`. The blanket `config.json` rule (.gitignore:16) also drops every file of that name anywhere.
- Why: rules were added one incident at a time.
- Fix: add `.env.*` with `!*.example`, `*.pem`, `*.key`, `credentials*.json`, `*.tfstate*`, `coverage/`, `*.tsbuildinfo`, `*.log`, `.vite/`, `portal/e2e/_tmp/`, `portal/qa/`; scope `config.json` to the folder that needs it. Size S. Repo: other (root)
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-57: History keeps the owner's home path in old docs and the old README
- Severity: minor
- Kind: trust
- Where: dca8e2f33, README.md (538 lines removed 5 Nov) and portal/prototypes/README.md; af71899dd, docs/ux-audit-ai-3d-storymaker-2026-11-08.md (21 lines, added in f554496c4), docs/fail-open-audit.md (added in 39ebad14a), docs/repo-consolidation.md (added in 7de8e54bb), schema/synth/README.md; fa5a4ec11, portal/vendor/README.md; 3e473f866 and 11a9d70a3, the removed UI handoff note of 2 November
- Evidence: READ. `git log --since=2026-11-01 -G` for the home path, then added and removed lines per commit: 13 file changes in 8 commits. The path is gone from HEAD apart from EH-53 but stays readable in these commits. Earlier history was not scanned.
- Why: docs and the old README used absolute paths; the 5 and 9 November sweeps cleaned HEAD only.
- Fix: none without a rewrite; record it in the history decision together with EH-23. Size S. Repo: other
- Ledger: new (the 28 November decision weighed only the hostname)
- Verified: corrected. Eight commits is right, but they hold 107 file changes, not 13, most of them deleted documents under `docs/`; `README.md` never held the path in any revision.

#### EH-58: The invocation page tells people replay may not exist
- Severity: polish
- Kind: dead-end
- Where: `portal/src/pages/observability/InvocationDetailPage.tsx:190-191`, `:411`
- Evidence: READ. A 501 answer toasts "Replay coming soon", and the button's title reads "backend may return 501 — replay coming soon". The server has had the route since `middleware/src/routes/invocations.ts:616`.
- Why: wording left from before the route was built. Not checked: whether the route can still answer 501.
- Fix: drop the 501 branch and the title, or name the real condition. Size S. Repo: portal
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code. `middleware/src/routes/invocations.ts` has no 501, which settles the finding's open point.

#### EH-59: Dead page files, and three identity pages nothing links to
- Severity: polish
- Kind: consistency
- Where: `portal/src/pages/pipelines/pipelinesSurfaces.ts`, `pages/social/socialSurfaces.ts`, `pages/local-compute/HeadroomBar.tsx`, `pages/runbooks/BriefSkills.tsx`, `pages/runbooks/RunBriefPanel.tsx`, `pages/social/SocialSummaryCard.tsx`; routes `/admin/identity/roles`, `/admin/identity/policies`, `/admin/identity/schema`
- Evidence: READ. An import walk from `portal/src/main.tsx` reaches 610 of 616 page files; these six (394 lines) are imported by nothing but tests. The three identity paths appear in `portal/src/App.tsx` and as a literal nowhere else in `portal/src`; the command list links only "Identity Users". Not walked in a browser: a tab strip that builds the path from a variable would not show in this search.
- Why: left behind when the tenant summary cards and the run brief were replaced.
- Fix: delete the six files; link or remove the three routes. Size S. Repo: portal
- Ledger: new

#### EH-60: Tilt's two Colima forwards start on every `tilt up`
- Severity: polish
- Kind: consistency
- Where: `Tiltfile:2,49-63`
- Evidence: READ. The header says "No Docker or AWS needed", but `platform-api-forward` and `social-docs-forward` have no `auto_init=False` and run `colima ssh-config`, so on a machine without Colima two resources go red. The README says some forwards need Colima; it does not say they can be ignored.
- Why: the forwards were added for the owner's real-media setup.
- Fix: `auto_init=False` on both, or guard them on `middleware/.env.tilt.local` existing. Size S. Repo: other
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-61: Two stacks have no infrastructure test
- Severity: polish
- Kind: missing
- Where: `infra/test/`
- Evidence: READ. 24 classes extend `Stack` under `infra/lib`; `AuthorizationStack` and `PortalStack` are referenced by no file under `infra/test`. CI runs the infra tests (`.github/workflows/ci.yml:90-110`).
- Fix: a synth assertion test each. Size S. Repo: infra
- Ledger: new
- Verified: corrected. One stack, not two: `infra/test/portal-stack.test.ts:97-99` synthesizes the app and asserts on the portal template without spelling the class name. The authorization stack has no assertion of its own.

#### EH-62: The ledger's summary no longer matches its rows
- Severity: polish
- Kind: docs
- Where: `docs/ledger.md:11,14,15`
- Evidence: READ. Pins, the deck builder line and the row counts; see the table above.
- Fix: refresh "Where things stand" when K-1 rows close. Size S. Repo: other
- Ledger: new

#### EH-63: Seven permanent `it.skip` placeholders and a flag that hides about 32 contract tests add noise to every skip count
- Severity: polish
- Kind: tests
- Where: `middleware/src/lib/interviews/runs/__tests__/executor-contract.ts:236-242`, `agentcore-executor.test.ts:179`
- Evidence: READ. The block title says only a real backend proves these cases; `mock-executor.test.ts:30` registers it on every run, so 7 skips appear every time, while the real proof is `docker-executor.real.test.ts` (Docker, gated) and one live test for AgentCore.
- Why: A permanent skip is indistinguishable from a gated one in the jest summary, which made the 184 hard to account for.
- Fix: Delete the placeholders (the real tests exist) or turn them into `it.todo`, and say in the contract's comment where each hostile case is proven. Size S. Repo: middleware
- Ledger: new

#### EH-64: Docker build scripts cite a deleted `CLAUDE.md` in their error text
- Severity: polish
- Kind: docs
- Where: `scripts/docker/middleware-image-build.mjs:58`, `scripts/docker/social-images-build.mjs:35,89`
- Evidence: READ. The message reads "Account ... must never be used for this project (CLAUDE.md)" and the comment at line 35 says "CLAUDE.md: a personal account that must never receive this project". `CLAUDE.md` was removed on 5 November.
- Why: The rule still holds in code (the `FORBIDDEN_ACCOUNTS` check) but the cited source is gone, so a reader cannot find the reason.
- Fix: Point the message at the place that now records the rule (for example `SECURITY.md` or `docs/next-steps.md`). Size S. Repo: other
- Ledger: new
- Verified: confirmed by an independent re-read of the cited code.

#### EH-65: stale local folders and a lagging local main
- Severity: polish
- Kind: docs
- Where: local sibling folders `ui-components-2515`, `websocket-gateway`; the app's local `main` branch
- Evidence: READ. `ui-components-2515` is a separate clone on `t49-second-release` at 2.546.0, clean, 1.0 GB, 24 commits behind GitHub's main (`gh api repos/connorhoehn/ui-components/compare/accd24979...a50e579dd`). `websocket-gateway` is not a git repository (`git -C websocket-gateway remote get-url origin` fails); it holds 71 screenshots, a `.playwright-mcp` log folder and an empty `.git/info`, 26 MB, newest file 2026-09-10; `gh repo view connorhoehn/websocket-gateway --json nameWithOwner` answers `connorhoehn/realtime-examples`. In the app repo `git branch -vv` shows `main c61924024 [origin/main: behind 36]` while the checked-out `codex/milo-coding-film` equals GitHub's head db9474c39.
- Why: leftovers from earlier sessions; the docs and compose comments still say "websocket-gateway" for realtime-examples' server (`docker-compose.yml:173`).
- Fix: delete the two folders (the clone is clean) and fast-forward local main. Size S. Repo: agent-portal (local housekeeping)
- Ledger: already row B-6 (the release-clone item; adds the websocket-gateway folder and the lagging main)

#### EH-66: a stale credential secret remains in realtime-examples
- Severity: polish
- Kind: trust
- Where: realtime-examples repository secrets and `.github/workflows/ci.yml:79-88`
- Evidence: READ. `gh secret list -R connorhoehn/realtime-examples --json name,updatedAt` gives `DC_REPO_TOKEN@2026-04-29` and `GH_PACKAGES_TOKEN@2026-11-08`; the workflow still reads `secrets.DC_REPO_TOKEN || secrets.GITHUB_TOKEN`. Every other repository has only `GH_PACKAGES_TOKEN`.
- Why: an older token with unknown scope outlived the switch to one shared secret.
- Fix: remove the fallback and the secret, then revoke the token. Size S. Repo: realtime-examples
- Ledger: new

#### EH-67: A build cache and a spec's screenshots are tracked
- Severity: polish
- Kind: consistency
- Where: portal/tsconfig.tsbuildinfo; portal/qa/ (18 PNG files) written by portal/e2e/huddle-chat-polish.spec.ts:114, :120, :123
- Evidence: READ. `git ls-tree -l` and `git log`: the build cache (39 KB) was added once in 364aa4f00 and never updated, and no portal tsconfig enables incremental builds, so it is stale. The screenshots (2.9 MB) were also added once in 364aa4f00; the spec rewrites them on every run, so a commit after any run churns binaries.
- Fix: untrack both; ignore `*.tsbuildinfo`; send the spec's screenshots to an ignored folder such as portal/test-results/. Size S. Repo: portal
- Ledger: new

#### EH-68: Fixture email addresses use a domain on a public TLD
- Severity: polish
- Kind: consistency
- Where: 6 files under middleware/src, agents/devbox, notebooks/gcp, notebooks/aws and docs/microvm-runner-design.md (40 hits, 21 addresses; lines not recorded)
- Evidence: READ. Email domains in tracked files, counted: 324 hits on reserved example domains and 40 on the app's own fictional domain, which sits on a public TLD instead of a reserved name.
- Why: the demo brand doubled as a mail domain.
- Fix: move fixture addresses to `example.com` or a `.test` name, so nothing can ever mail a domain someone else could register. Size S. Repo: middleware and other
- Ledger: new

### Tables

**Corrections to these tables from the verification.** Pages by tenant: observability has about 3 pages with nothing, not 16, and the total is about 27, not 41; at least five pages have a unit test, not one; strike the 13 observability pages other than the compare-runs and tool-calls pages, and the new initiative deck page, from the list of pages with nothing. Skipped tests by gate: 11 bare `test.skip()` calls, not 12; the interviews Postgres row is 29 tests by search against about 26. Route families: `tenant-search.ts` is 33 lines, not 34.

#### Mock-only features, stubs, hidden and unreachable (checks 1 to 3)

##### How the mock is switched
`npm run dev:mock` (`middleware/package.json:10`) sets `DEV_OFFLINE`, `MOCK_AURORA`, `MOCK_AGENTCORE`, `MOCK_GUARDRAILS`, `MOCK_CLOUDWATCH` and `MOCK_QUEUE`, read once in `middleware/src/config.ts:88-95` and `:116-128`. Most providers branch on `config.mock.aurora`: fixtures from `middleware/src/mock` when on, SQL through the Aurora Data API when off. A second family of stores ignores that switch and picks its backend from its own variable (`RUNBOOK_*`, `SOCIAL_CHAT_STORE`, `SEARCH_INDEX_*`, `REDIS_URL`, `MESSAGE_QUEUE_URL`). The gaps below are almost all in that second family, or in providers that never got a second branch.

##### Features against a real store
| Feature | Mock | Real store | What is missing |
|---|---|---|---|
| Access tenant: catalog, requests, steps, reviews, delegations, policies | Fixtures (`mock/access-*.ts`) | None wired. The statements exist in `middleware/src/lib/access/sql.ts`; the schema is `schema/access_schema.sql` | The provider is synchronous and fixture-only; every call outside the mock answers 503 (EH-2) |
| Runbooks and run reports (Pipelines) | Fixture rows (`mock/runbooks.ts`, `mock/run-reports.ts`) | A DynamoDB store (`lib/runbooks/store-dynamo.ts`) | Chosen only when a `RUNBOOK_*` variable is set; no deploy code sets one or creates the table, and the fallback is the fixture, not a refusal (EH-3) |
| Runbook candidates (Pipelines definitions) | `mock/promotions.ts` | None | "There is no Aurora table behind them; every environment reads the fixture" (EH-25) |
| Design reviews (Work, `routes/designs.ts`) | `mock/design-reviews.ts`, writes held in memory | None wired; `schema/design_reviews_schema.sql` exists | The provider has no switch at all (EH-5) |
| Prompt evals and the deploy gate they feed | Simulated outputs, cases from a fixture | Run rows are stored; the outputs are still simulated | No model is called in any environment (EH-4) |
| Pipeline queues | In-process queue (`MOCK_QUEUE`) | The message-queue service (`lib/mq-client.ts`) | `MESSAGE_QUEUE_URL` is set by no deploy code, so a deployed middleware also runs the in-process queue (EH-6) |
| Search index | In-memory index | A key-value store over the DynamoDB protocol | `SEARCH_INDEX_*` is set by no deploy code: one memory index per process (EH-26) |
| Notification inbox | In-process map plus a seed | Redis (`REDIS_URL`) | Nothing in code; the deploy code sets `REDIS_URL`. Without Redis nothing survives a restart (`lib/notification-store.ts:1-11`) |
| Social chat and threads | Memory | DynamoDB (`SOCIAL_CHAT_STORE=dynamo`) | Only with the social stack deployed; otherwise the deploy code itself warns that chat is in memory (`infra/lib/middleware-service-stack.ts:1277`) |
| Social rooms, teams, calls, recordings | Fixtures | platform-api (`providers/social-platform.ts:83-97`) | Needs platform-api and the media stack; with neither the backend is `none` |
| Candidates (interviews) | Memory stores | A SQL store for every sub-store (`lib/interviews/*/store-sql.ts`), S3 for resumes | The flag follows the mock switch, so it is off on a real cluster until set; the code runner defaults to a scripted mock (`lib/interviews/runs/select.ts:3-5`) |
| Meeting assistant (Milo) | Memory store, scripted session, tap simulator | SQL store (`lib/meeting-assistant/store-sql.ts`), a media server | Off by default; needs the media address, token and sink (`config.ts:97-114`) |
| Work graph, work items, sprints, decisions, budgets, spend, bots, agent jobs, local compute, voice sessions, the four deck stores, assessment | Fixtures | Aurora, with a schema file each under `schema/` | Nothing found missing in code. Read only as far as "the provider has both branches"; no real store was exercised |

##### Feature flags and what each hides
| Flag | Default | What it hides when off | Where |
|---|---|---|---|
| `VITE_ENABLE_ASSESSMENT`, `_SOCIAL`, `_PIPELINES`, `_ACCESS`, `_INTERVIEWS` | On (off only when set to `false`) | The whole tenant | `portal/src/lib/features.ts`, `tenants/manifest.json` |
| `VITE_VOICE_NAVIGATOR` | On in a dev server, off in a production build | The voice dock in the footer | `portal/src/lib/features.ts` (`voiceNavigatorEnabled`); set nowhere under `infra/lib` or `docker-compose.yml` |
| voice log | Dev server only, and only with the navigator | The voice log pages | `portal/src/lib/features.ts` |
| `MEETING_ASSISTANT_ENABLED` | Off | Every `/api/calls/:callId/assistant` route answers 404 | `middleware/src/config.ts:97-100`; the deploy code can set it (`infra/lib/middleware-service-stack.ts:1401`) |
| `INTERVIEWS_ENABLED` | Follows `MOCK_AURORA`: on in the mock, off on a real cluster | Every `/api/interviews` route answers 404 | `middleware/src/lib/interviews/flag.ts:5-16` |
| `INTERVIEWS_RUN_BACKEND` | `mock` | The candidate's code never runs; a scripted result is shown | `middleware/src/lib/interviews/runs/select.ts:3-5` |

##### Stub markers
`portal/src` and `middleware/src`, tests and the mock folder excluded: 15 `TODO`, 1 `HACK`, 0 `FIXME`, 2 "coming soon", 2 "not yet". The markers are few; the unfinished features are mostly unmarked second branches (the table above). The ones that mark something unfinished are EH-5, EH-27, EH-58 and EH-28. The rest are history notes ("replaced a registration stub") or the word used in prose.

##### Pages and routes
616 source files under `portal/src/pages` (tests and stories excluded); 610 are reachable by import from `portal/src/main.tsx`. `portal/src/App.tsx` declares 260 leaf routes, 58 of them redirects. 27 rendering routes have no literal link elsewhere in `portal/src`: 24 are the `/<tenant>/communication/*` routes, which are built from the tenant root at run time, and three are `/admin/identity/roles`, `/policies` and `/schema` (EH-59).

#### Running it fresh, deploying it, documents (checks 7, 8, 10)

##### README walk

Read as a newcomer on a clean machine, without installing or running anything. "Exists" means the file, folder or npm script is in the tree at `main` (db9474c39).

| What the README names | Exists? | Note |
|---|---|---|
| `.nvmrc` (Node 22), Node 20.19 or newer | Yes | `.nvmrc` is `22`; `portal/package.json:9-11` and `middleware/package.json:4-6` declare `>=20.19`. Consistent. |
| SSH access to two private dependency repositories (`service-runtime`, `distributed-core`) | Pins exist | `middleware/package.json:44,63`; the vendored realtime-modules 0.156.0 and message-queue 0.7.0 tarballs carry the same two `github:` pins. Both lock files resolve them as `git+ssh://` (`portal/package-lock.json:1677,8790`; `middleware/package-lock.json:3281,9296`). The README does not say a C/C++ toolchain is needed (EH-30). |
| "Everything else in the install is public or vendored in `portal/vendor/`" | Mostly | Also vendored: `middleware/vendor/` (message-queue) and `infra/vendor/` (the CDK constructs). All four tarballs are tracked. The middleware installs realtime-modules from `../portal/vendor/` (`middleware/package.json:43`), so the two folders cannot be installed apart. |
| `cd middleware && npm install`, `npm run dev:mock` on :3001 | Yes | `middleware/package.json:10` sets every variable the mock start needs inline (`DEV_OFFLINE`, the `MOCK_*` switches, `INSECURE_DEV_MODE`, `AUTH_DEMO_MODE`, blanked Cognito and secret ARNs). No `.env` is needed. |
| `cd portal && npm install`, `npm run dev` on :5183 | Yes | `portal/package.json:14` (`vite`); port and bind from `portal/scripts/dev-server.mjs` via `portal/vite.config.ts:111-112`. |
| `/workspaces` persona picker | Yes | `portal/src/App.tsx:361`. |
| `curl :3001/api/health` answers `orgiq-middleware` | Yes | `middleware/src/lib/health-handler.ts:31`. |
| `OPENAI_API_KEY` in `middleware/.env` | Yes (optional file) | Read by `middleware/src/config.ts:61-71`; without a key `DEV_OFFLINE` turns on the scripted voice (`config.ts:72-78`). |
| `PORT`, `PORTAL_PORT`, `API_PROXY_TARGET` (probes :3001 then :3011), `BIND_HOST` | Yes | `portal/vite.config.ts:41-44`; `middleware/src/lib/bind-host.ts:13`. |
| `@orgiq/middleware` package name | Yes | `middleware/package.json:2`. |
| `tenants/manifest.json`, six tenants, `portal/src/pages/` | Yes | Six tenants in the manifest. |
| Tilt (`tilt up`), "some optional forwarding services also need Colima" | Yes | `Tiltfile`; see EH-60 on what the forwards do without Colima. |
| Docker "for notebooks and the social compose profile" | Profile exists | `docker-compose.yml` profile `social`. The guide it cites is deleted and the README gives no start command (EH-10). |
| `infra/scripts/` deployment scripts | Yes | `deploy.sh`, `destroy.sh` and eight schema apply scripts. No deploy runbook (EH-8). |
| 38 linked documents in "Map of the documents" | All exist | Two status cells are wrong (EH-34). |
| Example env files (`.env.example`, `middleware/.env.example`, `portal/.env.example`, `.env.social.example`) | Exist, not mentioned | The README names none of them. `portal/.env.example` sets a trap (EH-32). |

##### First-run obstacles on a clean machine

| Obstacle | Where (file:line) | Documented? |
|---|---|---|
| `npm install` in `portal/` and in `middleware/` clones two private repositories over SSH | `middleware/package.json:44,63`; lock files as above | Yes (`README.md:10`) |
| npm prepares the `distributed-core` git dependency by installing its devDependencies, among them the native `lz4` 0.6.5 (node-gyp), so the install needs a C/C++ toolchain and Python | distributed-core `package.json` at the pinned SHA (`prepare` script; `lz4` dev dependency with an install script in its lock) | No (EH-30) |
| The two package folders depend on each other's vendor folder | `middleware/package.json:43` | Only in `portal/vendor/README.md:2` |
| `docker compose up` (default services) fails to build without `.docker-libraries/`, a generated build context | `docker-compose.yml:49,79`; `.gitignore:34`; generator `scripts/docker/prepare-libraries.mjs:10` | No (EH-31) |
| The compose `middleware` service bind-mounts `middleware/.env.aws`, which a fresh clone lacks (Docker then creates a directory at that path; inferred, not run) | `docker-compose.yml:56` | No |
| The `social` profile builds from sibling repositories at fixed relative paths (`../realtime-examples`, the parent folder for platform-api, `../live-video-streaming`), with SSH forwarding and a `GH_TOKEN` build secret; realtime-examples is private (ledger CI-1) | `docker-compose.yml:133-141,247-254,340-347,409-410` | Partly: variables in `.env.social.example`; the guide is deleted (EH-10) |
| The social profile must be started through `node scripts/social-documents.mjs up`, not compose | `Tiltfile:14` | Only in a Tiltfile comment |
| Copying `portal/.env.example` as it says points the portal's realtime gateway at :8080, where nothing listens | `portal/.env.example:2,9` | Wrong in the file (EH-32) |
| Running against a deployed environment (`npm run dev`, not `dev:mock`) needs `middleware/.env.aws`, generated by `schema/dump-stack-outputs.sh`, which no document names | `middleware/src/config.ts:24-52`; `schema/dump-stack-outputs.sh:2-9` | No (EH-33) |
| Real media in Tilt needs a gitignored `middleware/.env.tilt.local` JSON with no example | `Tiltfile:15-18` | No |
| 240 of the 287 variables the middleware reads appear in no README, example file or the `dev:mock` script | Count from `middleware/src` (excluding tests) | No; most have defaults (EH-35) |
| Nothing else silent was found: the mock start reads no home-directory file, needs no generated seed data (the runbook bundles are tracked as `middleware/src/mock/runbook-bundles.generated.ts`), and runs no migration | `middleware/src/config.ts`; `.gitignore` | n/a |

##### Deploy prerequisites

Read from the code only; nothing was synthesized or deployed.

| Prerequisite | Where the code needs it (file:line) | Written down? (document) |
|---|---|---|
| `cdk bootstrap` of the target account and region | Any CDK deploy | No. No tracked document or script mentions it (EH-8) |
| An environment file naming account, region, prefixes and features | `infra/bin/app.ts:35-40`; `infra/environments/lab.json` | Only in code comments and `deploy.sh:43-47` |
| The middleware image built and pushed to the stack's ECR repository as `:latest` before the service can run (two-phase: deploy, push, redeploy) | `infra/lib/middleware-service-stack.ts:163-167,1496`; `scripts/docker/middleware-image-build.mjs` | Code comments; `scripts/README.md` row "docker/" |
| Agent images pushed before the runtimes pin a digest (`agents/build-all.sh`, then deploy again) | `infra/lib/agentcore-runtime-stack.ts:15-40` | Code comment only |
| The portal bundle published separately (`scripts/portal-publish.mjs`) | `infra/scripts/deploy.sh:162` | `scripts/README.md` row only |
| Document-workspace and social images pushed first; their digests are context values | `infra/bin/app.ts:578-600`; `scripts/docker/document-workspace-push.mjs`, `social-images-build.mjs` | `infra/docs/document-workspace-deployment.md` for the documents part; the social deploy plan is deleted (EH-9) |
| Database logins (`orgiq_app_middleware`, the graph reader) and row-level security, created only by `python3 schema/apply_all_seed.py --roles-only` | `infra/lib/aurora-stack.ts:203-237`; `schema/manifest.json:392-404` (kind `seed`) | `infra/SECURITY-NOTES.md:107-121`, but only as "migration order for an existing environment"; `deploy.sh` never runs it (EH-1) |
| Python with `boto3` for the migration runner (`.venv-synth` or the system `python3`) | `infra/scripts/deploy.sh:861-863` | No requirements file for `schema/`; `.venv-synth` named only in `scripts/README.md:9` |
| Hand-made secrets, by name: `<prefix>/openai/api-key` (voice and Milo) | `infra/lib/middleware-service-stack.ts:1307-1318` | `infra/SECURITY-NOTES.md` |
| `<prefix>/github-app` (per-run GitHub tokens), passed as `githubAppSecretArn` | `infra/lib/middleware-service-stack.ts:999-1008` | Its runbook (`docs/github-app-tokens-runbook.md`) is deleted |
| An existing gateway service-auth secret, `gatewayServiceAuthSecretArn` | `infra/bin/app.ts:475-486` | No document |
| A certificate (`certificateArn`) and `portalAlbOriginHost` for the portal | `infra/bin/app.ts:473`; SECURITY-NOTES step 7 | `infra/SECURITY-NOTES.md` |
| A websocket gateway "deployed on Kubernetes (Helm in-cluster)" for realtime in the cloud | `infra/lib/middleware-service-stack.ts:79-84` | Its guide `docs/deploy-via-operator.md` is deleted; `k8s/` has no gateway manifest (EH-36) |
| Bedrock model access for the registry's models (Nova Pro and fallbacks) | `infra/config/model-registry.json` | No document. Possibly automatic on current accounts; not checked |
| 98 CDK context keys; 68 appear in no document (for example `alertEmail`, `deploySocial*`, `devbox*`, `turn*`, `sfu*`, `middlewareAutoscale`) | `infra/bin/app.ts`, `infra/lib/*.ts` | Code comments only (EH-8) |
| One command for everything | `infra/scripts/deploy.sh` (`cdk deploy --all`, sweeps, schema migrations) | It builds and pushes no image and creates no login, so it is not one command for a first deploy |

##### Features against deployed infrastructure

"Set by infra/k8s?" means a variable the middleware reads is assigned somewhere under `infra/lib`, `infra/bin` or `k8s/`. About 96 of the 287 variables are.

| Feature | What the middleware needs for a real store (variables) | Set by infra/k8s? | Gap |
|---|---|---|---|
| Work graph, initiatives, budgets, spend ledger, bots, access, interviews, decks, local compute, flow runs | Aurora (`AURORA_*` secret and cluster ARNs) and the repeatable schema files (`access_schema`, `interviews_schema`, the four deck schemas, `local_compute*`, `flow_runs`, spend and budget files) | Yes; schema applied by `python -m schema.migrate` in `deploy.sh:849-893` | Logins are not created on a first deploy (EH-1) |
| Runbooks, learning-loop proposals and briefs, run reports | `RUNBOOK_TABLE` / `RUNBOOK_DYNAMODB_ENDPOINT` / `RUNBOOK_STORE` | No; no stack creates a runbooks table | Mock-only: a deployed task serves the fixture runbooks (FD-7) |
| Pipelines queues | `MESSAGE_QUEUE_URL`, `MESSAGE_QUEUE_AUTH_SECRET`, `PIPELINES_QUEUE_NAMES` | No; no stack deploys the message-queue service | Falls back to the in-process queue the mock uses (FD-9) |
| Search | `SEARCH_INDEX_TABLE` / `SEARCH_INDEX_DYNAMODB_ENDPOINT` | No | In memory per task; rebuilt from providers (FD-9) |
| Social chat, presence, huddles, calls | `SOCIAL_CHAT_STORE=dynamo`, `SOCIAL_CHAT_TABLE_PREFIX`, realtime URLs, `REDIS_URL` | Yes, with `-c deploySocial=true` (`middleware-service-stack.ts:1172-1173`); otherwise in memory with a synth warning (`:1277`) | Call reaction capture (`CALL_REACTION_TABLE`) is never set, so reactions are not recorded; the gateway itself is a Kubernetes service with no manifest here |
| Documents and the CRDT canvas | `DOCUMENT_*` (8 set) | Yes (document-workspace constructs) | The comment import (`DOCUMENT_COMMENT_IMPORT_*`) is local-only by design |
| Interviews (Candidates) | `INTERVIEWS_ENABLED`, `INTERVIEWS_RESUME_BUCKET`, code interpreter grant | Yes, with `-c interviews=true` (`middleware-service-stack.ts:1335-1380`) | None found |
| Voice navigator | `OPENAI_API_KEY` from `<prefix>/openai/api-key` | Yes, with `-c voice=true` | Secret made by hand (documented in SECURITY-NOTES) |
| Meeting assistant (Milo) | `MEETING_ASSISTANT_ENABLED`, `MEETING_ASSISTANT_MEDIA_*` (5 set) | Yes | The nine `MILO_*` settings, including `MILO_TURN_OWNER`, are never set, so the cloud runs the defaults |
| Devbox and microVM runner | `DEVBOX_*`, `MICROVM_*` | Partly (2 and 5 set) | `DEVBOX_RUNTIME_ARN` and `MICROVM_ENDPOINT_ARN` never set; whether they have other sources was not checked |
| Connected sources (credential vault) | `WORKLOAD_IDENTITY_ARN` | No | `middleware/src/providers/connected-sources.ts:49` throws when unset; feature cannot work deployed (not traced further) |
| Knowledge base | `KB_*` / `KNOWLEDGE_*` | Yes | P-3 migration still owed |

##### Documents that mislead

Not repeated here: the ledger's own list (`docs/ledger.md:233-240`).

| Document | What it says | What is true (file:line) |
|---|---|---|
| `README.md:130` | `docs/deck-builder-plan.md`: "Plan; nothing built" | Ledger K-1 lists the engine, in-place editor, typed operations and templates as done; the plan was last changed 26 November |
| `README.md:120` | "The other `FILM-*` reports in that folder are earlier takes" | `docs/milo-rebuild/FILM-8-SYSTEM-DESIGN-REPORT.md` is a later film and is missing from the map, as are `deck-edit-operations.md`, `deck-spike-report.md`, `deck-tour-film-report.md`, `deck-voice-film-report.md` |
| `README.md:85` | Two dependency repositories are private | Ledger CI-1 also names realtime-examples and pipeline-runtime as private; realtime-examples is a build context of the social profile (`docker-compose.yml:136`) |
| `docs/ledger.md:11` | Pins are ui-components 2.546.0 and realtime-modules 0.151.0 | Vendored 2.551.0 and 0.156.0 (`portal/package.json:49-50`) |
| `docs/ledger.md:14` | "A deck builder is planned and not started (K-1)" | Its own K-1 row lists the built parts |
| `docs/ledger.md:15` | "91 rows are open: Candidates 20, dependency repositories 14, ... platform and money 12" | 87 rows in the tables: Candidates 19, dependency repositories 13, platform 10 |
| `SECURITY.md:3-4` | "It is not deployed anywhere, and no production instance exists" | The ledger records deploys on 26-27 October (P-1) and the microVM runner's first real deploy (P-4); `infra/environments/lab.json` is a live environment file. "No production" may hold; "not deployed anywhere" does not |
| `SECURITY.md:7-8` | The services "refuse to start" with the dev flag in production | The middleware ignores the flag in production (`middleware/src/lib/insecure-dev-mode.ts:24-26`); it refuses to start only when a named shortcut such as `AUTH_DEMO_MODE` is set without it (`middleware/src/index.ts:216-223`) |
| `schema/README.md:8-45` | Apply the schema by running `orgiq_schema.sql` through `aws rds-data`; expect 13 tables | The deploy applies 73 manifest entries with `python -m schema.migrate` (`infra/scripts/deploy.sh:849-893`); the README never names the runner, the manifest or `--roles-only` |
| `schema/README.md:58` | The demo admin holds admin "in all five tenants" | Six tenants (`tenants/manifest.json`) |
| `portal/.env.example:10-13` | The BFF "does not implement /ws" | The middleware hosts the gateway at `/ws` (`middleware/src/lib/realtime-gateway.ts:99`), on unless production (`middleware/src/lib/gateway/auth.ts:37-42`) |
| `portal/.env.example:17`, `docker-compose.yml:99`, `infra/bin/app.ts:145,578`, `infra/lib/middleware-service-stack.ts:82,1002`, `infra/lib/agentcore-runtime-stack.ts:300`, `infra/lib/aurora-stack.ts:402`, `infra/scripts/deploy.sh:849`, `k8s/crds/*.yaml:8` | Cite guides for the meeting rooms, social local stack, social calls deploy, operator deploy, GitHub App tokens, read-only graph role and schema migrations | All deleted in the hand-over sweep: 19 of the 27 document paths cited from `infra/`, `k8s/`, compose, Tilt and CI do not exist (EH-9) |
| `.env.example:3-4` | `NEPTUNE_GRAPH_ID`, `AGENTCORE_ENDPOINT` | Nothing in the repository reads either |
| `docs/voice/page-ids.md` (map status "Current") | Page ids for orgiq, admin, assessment, social, pipelines, access | No Candidates section, though the palette has Candidates pages (`portal/src/components/shell/portalCommands.ts:368-374`); last changed 13 November |
| `docs/release-order.md:32` (status "Current") | "Every repository runs typecheck and tests on push" | Ledger CI-1: the private chain repositories have executed no job since 11 November |
| `scripts/README.md:45` (status "Current") | `check-search-writers.mjs` fails on 2 writers | Ledger CI-8: nine writers |

#### Tests and scripts (check 4)

Method note: nothing was run. Test counts come from reading source (`npx jest --listTests` lists 924 middleware test files; the portal uses `node --test`, not jest or vitest). Counts marked "approx." are estimates from `it(` and `test(` calls inside each gated block.

##### Skipped tests by gate

The middleware default run has one jest config (`middleware/jest.config.cjs`): no ignore patterns, no projects, `testMatch` is `**/__tests__/**/*.test.ts`. Every skip is therefore an in-file gate. CI (`.github/workflows/ci.yml`) has no `services:` block and sets none of these variables; `scripts/merge-check.sh`, the `package.json` scripts and `docker-compose.yml` set none either.

| Gate (variable or condition) | Needs | Test files | Tests (approx.) | Set by CI or any documented command? | What it protects |
|---|---|---|---|---|---|
| `REAL_SPEND_LEDGER_POSTGRES` + `ORGIQ_SPEND_LEDGER_POSTGRES_CONTAINER` | A labelled disposable Postgres 16 (pgvector) Docker container | 1 (`providers/__tests__/spend-ledger-postgres.test.ts`) | 8 | No CI. Only the docker and jest line in the file header | The spend ledger's writers, backfill and readers as real SQL (money) |
| `REAL_SPEND_HOLDS_POSTGRES` + container variable | Same | 1 (`spend-holds-postgres.test.ts`) | 13 | No CI. Header only | Spend holds (reserving budget before a run) as real SQL (money) |
| `REAL_BUDGET_PERIODS_POSTGRES` + container variable | Same | 1 (`budget-periods-postgres.test.ts`) | 7 | No CI. Header only | Per-user budget periods as real SQL (money) |
| `REAL_RUN_CONTROLS_POSTGRES` + container variable | Same | 1 (`run-controls-postgres.test.ts`) | 8 | No CI. Header only | Run controls (caps, stops) as real SQL |
| `REAL_JOB_ATTEMPTS_POSTGRES` | Same | 1 (`agent-job-attempts-postgres.test.ts`) | 9 | No CI. Header only | Agent job attempt records as real SQL |
| `REAL_WORK_DOCUMENTS_POSTGRES` + container variable | Same | 2 (`work-documents-postgres`, `work-documents-workspace-postgres`) | 8 | No CI. Header only | Work, document and workspace page store as real SQL |
| `REAL_ACCESS_POSTGRES` + container variable | Same | 1 (`lib/access/__tests__/access-postgres.test.ts`) | 11 | No CI. Header only | The access tenant's store (requests, approvals, provisioning) |
| `REAL_INTERVIEWS_POSTGRES` + container variable | Same | 1 (`lib/interviews/__tests__/interviews-postgres.test.ts`) | 26 | No CI. Header only | The interviews tenant's store (candidates, scorecards, runs) |
| `REAL_PAGE_THREAD_POSTGRES` + container variable | Same | 1 (`lib/__tests__/migrate-work-comments-postgres.test.ts`) | 7 | No CI. Header only | Migration of work comments into page threads on Postgres |
| `CALL_CHAT_TEST_REDIS_URL` + `CALL_CHAT_TEST_DYNAMODB_ENDPOINT` | Redis and DynamoDB Local | 2 (`call-chat-durable.integration`, `call-chat-redis.integration`) | 5 | `scripts/loadtest/README.md:357-379` shows soak commands that set them | Durable huddle membership and call chat over the real stores |
| `CALL_FEATURE_CLUSTER_REDIS_URL` + `CALL_FEATURE_CLUSTER_DYNAMODB_ENDPOINT` | Redis and DynamoDB Local | 1 (`call-features-cluster.integration`) | 4 | No | Call features across replicas |
| `CALL_PAGE_TEST_REDIS_URL` | Redis | 1 (`call-pages-redis.integration`) | 1 | No | Call page state on Redis |
| `TEST_REDIS_URL` | Redis | 2 (`devbox-fleet-shared`, `replica-fleet`) | 10 | Named in `scripts/loadtest/README.md` | Devbox fleet shared backend, replica fleet leases, leader-elected reaper |
| `GATEWAY_FANOUT_REDIS_URL` | Redis | 2 (`realtime-gateway-fanout`, `realtime-gateway-routing`) | 5 | No | Realtime gateway fan-out between replicas, lease group |
| `REDIS_STORE_TEST_URL` | Redis | 1 (`redis-store`) | 2 | No | Notification store bounds and stalled-reply handling on a real Redis |
| `PAGE_THREAD_TEST_DYNAMODB_ENDPOINT` | DynamoDB Local | 1 (`migrate-work-comments-dynamo`) | 2 | No | Work-comment migration into DynamoDB |
| `SOCIAL_CHAT_DDB_IT` | DynamoDB Local | 1 (`realtime-gateway-social-dynamo`) | 1 | No | Social chat DynamoDB round trip |
| `REAL_GATEWAY_GUEST` + `GATEWAY_WS_URL`, `IV_CALL_ID`, `IV_LEAD_TOKEN`, `IV_GUEST_TOKEN` | A running gateway and a live interview call with Milo | 1 (`call-chat-guest.real-gateway`) | 2 (plus a placeholder that passes when off) | No. Header only | What a candidate sees of Milo's chat over a real socket |
| `REAL_INTERVIEWS_STACK_URL` | A running interviews stack | 1 (`interviews/invite/__tests__/realtime.H2.test.ts`) | 1 | No | The guest over the real `/ws` (row O-059) |
| `RECORDING_READ_ACCEPTANCE_URL` (+ `_PATH`) | platform-api with real recording artifacts | 1 (`providers/__tests__/recording-search-native-acceptance.test.ts`) | 4 | No | Recording search by participants, and denial to a non-participant |
| `REAL_RESUME_S3=1` + `INTERVIEWS_RESUME_BUCKET` | An AWS bucket | 1 (`interviews/resume/__tests__/bytes-store.test.ts`) | 1 | No | The S3 resume bytes store |
| `INTERVIEWS_CI_LIVE=1` (+ `INTERVIEWS_CI_ID`) | AWS AgentCore Code Interpreter (paid) | 1 (`interviews/runs/__tests__/agentcore-executor.test.ts`) | about 35 (3 own, about 32 from the shared executor contract run for 3 languages) | `docs/interviews-tenant-plan.md` and `infra/SECURITY-NOTES.md` mention it | The live code-runner contract on the cloud interpreter |
| `REAL_DOCKER_RUNS=1` (+ `REAL_DOCKER_LANGUAGES`) | Docker and pulled images | 1 (`docker-executor.real.test.ts`) | 1 shown as skipped (about 70 register when on) | `scripts/validate-interviews.d/I4.4.sh` sets it; that validator is not in CI | The Docker runner for 7 languages and the hostile programs (fork bomb, outside network, metadata address) |
| `existsSync('.venv-synth/bin/python')` | A Python venv at the repo root | 1 (`lib/__tests__/service-envelope-contract.test.ts`) | 1 | No. CI's `agents` job installs with plain `pip` | The Python callback signer against the TypeScript guard (live run) |
| `SEARCH_DRYRUN=<tenant>` | Nothing (a manual report) | 1 (`search-index/__tests__/catalog-dry-run.test.ts`) | 1 | No | A dry-run report, not a regression test |
| Unconditional (see next table) | n/a | 1 (`interviews/runs/__tests__/executor-contract.ts`, run through `mock-executor.test.ts`) | 7 | n/a | Placeholders |
| **Sum, jest** | | | **about 180 of the reported about 184** | | Remainder (about 4) is probably `it.each` rows or tests registered by helpers inside gated blocks that I did not expand |

Same pattern outside the 184:

| Gate | Needs | Files | Tests | Set by CI or documented command? | What it protects |
|---|---|---|---|---|---|
| `REAL_MIGRATE_POSTGRES` + `ORGIQ_MIGRATE_POSTGRES_CONTAINER` (Python `skipUnless`) | Postgres container | `schema/test_migrate_postgres.py` | not counted | No CI (`schema/` is not run by CI at all, see EH-12) | The schema migration runner on a real Postgres |
| `REAL_RLS_POSTGRES` (+ `RLS_MEASURE=1` for one timing test) | Postgres container | `schema/test_row_level_security_postgres.py` | not counted | No CI. Header shows the docker and unittest lines | Row-level security: an unset or wrong tenant setting returns no rows. `infra/SECURITY-NOTES.md:105` cites it as the proof |
| `REAL_AVATAR_POSTGRES` | Postgres | `scripts/avatars/backfill-postgres.test.mjs` | 1 | No | Portrait migration is idempotent on Postgres |
| `ORGIQ_BFF_CLUSTER_CRASH_ACCEPTANCE` | A BFF cluster | `middleware/test-support/bff-cluster-acceptance.mjs:259` | 1 | Named only in its own file | Crash acceptance of the BFF cluster |
| Playwright `REAL_MEDIA_ACCEPTANCE=1` | Local SFU and platform-api | 9 specs in `portal/e2e` | not counted | No CI (no Playwright in CI) | Real media: grid, reactions, breakout, bar surfaces, page calls |
| Playwright gateway-health gate (`/api/health` `realtime.gateway` must be `on`; needs `dev:mock:social`) | Running middleware with the gateway | 8 specs | not counted | No | Document chat, document save, cursors, meeting rooms |
| Playwright `CLOUD_PORTAL_URL`, `CLOUD_LOGIN_*` | A deployed cloud portal and logins | 3 specs | not counted | No | Cloud call and document smoke |
| Playwright `NATIVE_SCREEN_IDENTITY_ACCEPTANCE`, `ORIGINAL_DECK_RECOVERY_ACCEPTANCE` + `CDP_ENDPOINT` | A driven desktop browser | 2 specs | not counted | No | Native screen-recording identity, deck recovery |
| Playwright `VITE_MEETING_ROOMS` build flag | A portal built with the flag | `meeting-rooms.spec.ts` | not counted | No | Meeting rooms toolbar |
| Bare `test.skip()` when the seed has no rows | Seeded data | 3 specs (12 calls) | 12 | No | See EH-43 |
| Gates that are open today | n/a | `scripts/milo-judge/judge.test.mts` (`NEEDS_OWNER`: `middleware/src/lib/meeting-assistant/turn/turn-owner.ts` exists, so these run), `portal/src/__tests__/bundleNodeFree.test.ts:75` (needs `portal/dist`; CI builds first), `infra/test/nag.test.ts:42` (needs `cdk-nag`, listed in `infra/package.json`) | n/a | n/a | Not skipped in CI |

##### Unconditional skips and todos

No `it.todo`, `test.todo`, `xit`, `xdescribe`, `it.only` or live `it.failing` exists in `middleware`, `portal/src` or `scripts` (grep; `.failing` appears only in comments of four parse and limit tests describing pins that were since replaced).

| file:line | Kind | Reason given |
|---|---|---|
| `middleware/src/lib/interviews/runs/__tests__/executor-contract.ts:236-242` | 7 x `it.skip` | Block title: "only a real backend proves these; written in the plan by hand per backend". Registered once by the mock executor, so 7 skips on every run |
| `middleware/src/lib/interviews/runs/__tests__/docker-executor.real.test.ts:96` | `it.skip` placeholder | "needs REAL_DOCKER_RUNS=1 and the pulled images" |
| `portal/e2e/assessment-decks-real.spec.ts:205` | `test.skip(true, ...)` | "no assessment role lacks ScoreAssessment"; the comment above says the 403 is covered by a middleware test and `deckReadOnly` by a portal test |
| `portal/e2e/audit.spec.ts:93,98` | bare `test.skip()` | None (no rows) |
| `portal/e2e/observability.spec.ts:150,166,223,226` | bare `test.skip()` | None (no rows) |
| `portal/e2e/prompts.spec.ts:61,74,92,113,135` | bare `test.skip()` | None (no rows) |

##### Route families with no behaviour test

Of 148 route files under `middleware/src/routes/`, 139 have a test matched by file name or by import, and the other 9 are sub-routers mounted by a parent that has tests (`interviews/*`, `interview-invite-*`) plus `tenant-search.ts`. No whole family is untested. The gaps are single routes, each checked by a fixed-string grep over `middleware/src/**/__tests__` (0 hits unless stated).

| Route file | Lines | Mounted at | Nearest test, if any |
|---|---|---|---|
| `routes/tenant-search.ts` (`GET /` and `GET /answer`, four tenants) | 34 | `/api/assessment/search`, `/api/social/search`, `/api/pipelines/search`, `/api/access/search`, each behind its own gate in `index.ts:359-421` | Only social is requested (`routes/__tests__/communication-plane-authority.test.ts:176`). Assessment, pipelines and access have none; `/answer` has none for any tenant. Portal tests use fake fetches |
| `routes/meeting-assistant.ts`: `POST /extend`, `GET /turns`, `POST /turns/:turnId/result` (3 of 25 routes) | 1,397 | `/api/calls/:callId/assistant`, `/api/meetings` | `routes/__tests__/meeting-assistant-*.test.ts` cover the other routes |
| `routes/meeting-assistant-dev.ts`: `POST /api/dev/calls/:callId/typed-message`, `POST .../assistant-say` | 233 | root (dev only) | `meeting-assistant-audio.test.ts` and others cover the rest |
| `routes/interviews/milo.ts`: `POST /interviews/:id/milo-intro` | 187 | `/api/interviews` | `interviews-milo*.test.ts` cover the other four routes. Already ledger row C-23 |

Families whose only test is a shape snapshot or a coverage listing: not determined (see Not covered).

##### Pages by tenant

"Pages" here are the 168 `.tsx` files under `portal/src/pages/` that `portal/src/App.tsx` routes to (278 `<Route>` tags parsed). The other 231 `.tsx` files under `pages/` are parts rendered inside them and are not counted. "Unit test" means a test that imports the page file or is named after it. "Visited" means a URL literal for the page's route appears in a `portal/e2e` spec or a `scripts/journeys` script (the number in brackets: pages that appear only in route inventories, layout-audit lists or by name, which is not a behaviour check). Tenant folders: `access`, `assessment`, `interviews`, `pipelines`, `social`. The orgiq tenant's pages are spread over `iq`, `observability`, `admin`, `identity`, `ingest`, `capabilities`, `work`, `runbooks`, `bots` and the rest.

| Folder | Pages | With a unit test | Visited by e2e or journey | With nothing |
|---|---|---|---|---|
| observability | 24 | 0 | 2 (+6) | 16 |
| interviews | 18 | 0 | 15 (+2) | 1 |
| assessment | 15 | 0 | 12 (+2) | 1 |
| pipelines | 14 | 0 | 9 (+4) | 1 |
| social | 13 | 0 | 11 (+2) | 0 |
| access | 12 | 0 | 1 (+11) | 0 |
| (pages root) | 11 | 0 | 8 (+1) | 2 |
| iq | 11 | 0 | 6 (+2) | 3 |
| admin | 6 | 0 | 1 (+1) | 4 |
| identity | 6 | 0 | 1 (+2) | 3 |
| ingest | 6 | 0 | 0 (+1) | 5 |
| capabilities | 5 | 0 | 1 (+2) | 2 |
| work | 5 | 0 | 4 (+1) | 0 |
| runbooks | 4 | 0 | 4 | 0 |
| bots, knowledge, meetings, search | 2 each | 1 (bots) | 8 of 8 | 0 |
| projects | 2 | 0 | 1 | 1 |
| logging | 2 | 0 | 0 (+1) | 1 |
| budgets, communication, decisions, designs, library | 1 each | 0 | 5 of 5 | 0 |
| computers | 1 | 0 | 0 | 1 |
| **Total** | **168** | **1** | **89 (+38)** | **41** |

Wider unit-test picture: 25 page folders have `__tests__` (177 `.ts` files; assessment 23, projects 18, social 16, join 11, work 11, runbooks 11, pipelines 9, search 9, project-detail 8), but they test helper modules. Across all 399 page files, 2 are imported by a unit test (`bots/BotsPage.tsx`, `work/workShared.tsx`) and 3 more share a name with one (`interviews/pad/InterviewPad.tsx`, `interviews/pad/PadRunControl.tsx`, `join/ConsentStep.tsx`).

Tenants and journeys: interviews has its own runner (`scripts/journeys/interviews.mjs` and 67 files under `scripts/journeys/interviews/`). orgiq has feature journeys (`learning-loop*.mjs`, `budgets-*.mjs`, `meeting-assistant.mjs`, `voice-coverage.mjs`, `demo-moments.mjs`). Assessment, social and pipelines are reached only by cross-tenant journeys (assessment: `decks.mjs`, `leftovers2-*`; social: `call-chat-unread.mjs`, `clone-dm.mjs`, `decks.mjs`; pipelines: `decks.mjs` only). Access has none: the three journey files that name it are tests of the journey tool and `voice-coverage.mjs`. Playwright specs that name each tenant's routes: orgiq `/iq` 95, assessment 57, social 50, pipelines 30, access 2, interviews 1. CI runs no journey and no e2e spec (`grep -n 'journey\|playwright\|e2e' .github/workflows/ci.yml scripts/merge-check.sh` finds nothing), and `portal/package.json` has no e2e script, only `journey:*` scripts.

Pages with nothing, largest first (lines; route): `observability/CalibrationPage.tsx` (873), `observability/harness/RunDetailPage.tsx` (794), `observability/harness/HarnessHomePage.tsx` (774), `CanaryPage.tsx` (685; `/iq/canary`), `observability/OnCallPage.tsx` (662), `observability/harness/CompareRunsPage.tsx` (660), `iq/PromptHistoryPage.tsx` (607), `observability/DriftPage.tsx` (605), `iq/EvaluationsPage.tsx` (590), `observability/ModelComparePage.tsx` (554), `observability/GuardrailRulesPage.tsx` (512), `observability/InvocationSearchPage.tsx` (511), `observability/QualityPage.tsx` (486), `identity/PoliciesPage.tsx` (461), `observability/ToolCallsPage.tsx` (448), `observability/MemoryPage.tsx` (438), `observability/ApprovalQueuePage.tsx` (387), `capabilities/CapabilitiesHomePage.tsx` (345), `computers/ComputersPage.tsx` (339), `admin/ChangeReviewPage.tsx` (333), `ingest/SchedulesPage.tsx` (299), `observability/AuthzLogPage.tsx` (262), `iq/DiffPage.tsx` (255), `ingest/CrawlTargetsPage.tsx` (242), `DropPage.tsx` (229; `/drop/:token`), `identity/SchemaPage.tsx` (216), `identity/PolicyTestPage.tsx` (212), `observability/AgentMetricsPage.tsx` (208), `admin/KBDetailPage.tsx` (193), `assessment/ConfigurationPage.tsx` (177), `capabilities/PromptsPage.tsx` (160), `ingest/StoragePage.tsx` (157), `admin/KBRegistryPage.tsx` (148), `ingest/RunHistoryPage.tsx` (146), `pipelines/QueuesPage.tsx` (90), `projects/decks/NewInitiativeDeckPage.tsx` (76), `ingest/IngestLayout.tsx` (69), `admin/AdminLayout.tsx` (47), `interviews/RoundRedirectPage.tsx` (23), and 1 more (a 12-line redirect or layout; two 12-line files tie).

##### Scripts that reference missing files

Deleted since 1 November 2026 under `docs`, `scripts`, `.claude`, `.planning`: 3,774 paths (53 under `scripts/`). I scanned 375 files (`scripts/`, the `scripts` blocks of `portal`, `middleware` and `infra` `package.json`, `Tiltfile`, `ci.yml`) for repo paths and checked each exists. Every file named in the three `package.json` `scripts` blocks and in `ci.yml` exists. `node --check` on 210 `.mjs`/`.cjs` files and `bash -n` on 77 `.sh` files found 0 syntax failures. Unresolved relative imports in `scripts`, `portal/e2e`, `middleware/test-support`, `infra/scripts`, `tools`: 2 (one is the fixture `scripts/fixtures/hitl-decision/deck/Decide.tsx:3`, which is scanned and never compiled; one is `portal/node_modules/typescript`, an install dependency).

| Script | Missing path | Hard failure or degrades |
|---|---|---|
| `scripts/audit-loop/run.sh:79,98,105` | `scripts/validate-communication-plane.sh`, `scripts/audit-loop/sonnet-prompt.md`, `scripts/audit-loop/opus-prompt.md` | Hard failure: `sed` cannot read the prompt and `claude -p` receives an empty prompt. Ledger H-3 |
| `scripts/journeys/run-maps.mjs:10,131,273-284` and `maps.mjs:239,244,367` | `docs/journeys/` (whole folder: `coverage.md`, `audit-burndown.tsv`, `maps/`) | Degrades: `maps.mjs:174` returns no maps, the burn-down read is in a try/catch. `run-maps.mjs coverage --check` reports "stale" and exits 1. `scripts/README.md` says the runner "has nothing to walk until maps are written again" |
| `scripts/demo-content/merge-probe.mjs:10` | `docs/demo-content/` | Degrades: line 20 creates the folder |
| `scripts/audit-ui-dom.cjs:10`, `scripts/audit-ui-inheritance.cjs:10-11`, `scripts/lib/ui-audit-skill.cjs:6` | `scripts/audit.mjs`, `scripts/source-audit.cjs` inside the installed ui-dom-audit skill (not repo files) | Hard failure with a clear message when the skill is not installed (`npm run audit:ui` needs the pinned ui-components package or `UI_DOM_AUDIT_SKILL`) |
| `scripts/deploy/phases.mjs:87-92,223-227` | `agents/rollout.sh`, `agents/devbox/rollout.sh` | Degrades by design: `ctx.exists` falls back to `agents/base/build.sh` and `agents/build-all.sh` and `agents/devbox/build.sh` (all exist) |
| `scripts/docker/middleware-image-build.mjs:58`, `scripts/docker/social-images-build.mjs:35,89` | `CLAUDE.md` | Degrades: only a citation in an error message and a comment (EH-64) |
| `scripts/validate-newsroom-removal.sh:17,31` | `CLAUDE.md` and the removed newsroom files | Degrades: `[ -e "$area" ] || continue`; line 31 lists files that must be absent |
| `scripts/README.md` (12 references), `scripts/docs/removed-docs.txt` (103) | Removed docs | Not executed. The second is the removed-docs list `scripts/docs/check-links.mjs` reads in CI |

Output folders: `.gitignore:55` still ignores `docs/journeys/contracts/.partial/` (folder gone). `docs/audit-loop/`, `docs/demo-content/` and `docs/journeys/` are written to by scripts and are not ignored (`git check-ignore` returns not ignored for each), so running them leaves untracked files in `docs/`.

#### CI and dependency repositories (checks 5, 6)

All facts below were read on 2026-11-30 with `gh` and read-only `git` (no fetch, no install, no suites run). "sha7" is the first seven characters of the commit.

##### CI by repository

| Repository | Visibility | Latest default-branch run (date, sha7) | Result | Red since | Code or account | Failing step / first error |
|---|---|---|---|---|---|---|
| agent-portal | public | 2026-11-28, db9474c (equals GitHub head) | green (about 34 min wall, middleware shards 20-34 min of a 60 min limit) | not red now; 4 of the last 30 main pushes were red and recovered (see EH-51) | n/a | n/a |
| ui-components | public | 2026-11-28, a50e579 (tag v2.551.0, workflow "Publish Package") | green, but that is a publish run | n/a | n/a: the only workflow runs on tags and never runs a test | publish.yml runs `npm ci`, `npm run build`, `npm publish` only (EH-19) |
| realtime-modules | public | 2026-11-28, da34d64 (release 0.156.0, equals GitHub head) | cancelled (job timeout) | no red; the last 4 main runs were cancelled and none finished; last green 2026-11-27, c6694a7 | code/config (suite outgrew the 45 min job limit) | `Test` step cancelled at 45 min; log shows 232 PASS, 0 FAIL (EH-18) |
| platform-api | public | 2026-11-19, e029313 (equals GitHub head) | failure | 2026-11-19 (last green 2026-11-18, 1270e3c); not re-run since | code (dependency build) | `Run npm ci` (step 6): `lz4` `node-gyp rebuild` inside the distributed-core git dependency, `v8-isolate.h:1653:7: error: 'StackTrace' has not been declared` on Node 22.23.5 (EH-20) |
| realtime-examples | private | 2026-11-18, 3db0a54 | failure | red since 2026-04-25 (last green 2026-04-21, c838be5); zero-step (billing) since 2026-11-10 | account now; code before (last executed run 2026-11-08) | now: "The job was not started because recent account payments have failed or your spending limit needs to be increased." Last executed run: typecheck and 4,164 tests passed, then `Run azure/setup-helm` failed (EH-17) |
| pipeline-runtime | private | 2026-11-18, f44c0b0 | failure | 2026-11-11 (last green 2026-11-08, fa4b0d3) | account | same billing message, job `ci` 0 steps. Last executed run (PR, 2026-11-08) failed `Test` with TS2307 (EH-15) |
| event-catalog | public | 2026-11-10, 25fd768 (equals GitHub head) | green | n/a | n/a | green since 2026-11-08 |
| distributed-core | private | 2026-11-11, db7d729 (main, and tag v0.52.0) | failure | 2026-11-11 (last green 2026-11-08, f54ba1d) | account | same billing message; `docs-check`, `build`, `lint` 0 steps. Last executed run (PR, 2026-11-08) failed `Run npm test`: SqliteUnavailableError, Node 20.20.2 (EH-16) |
| service-runtime | private | 2026-11-11, 7fa5444 | failure | 2026-11-11 (last green 2026-11-08, e9d9486; the same commit 7fa5444 passed as a PR run on 2026-11-08) | account | same billing message, job `ci` 0 steps |
| message-queue | private | 2026-11-08, 7dace94 | green | n/a, but not pushed since 2026-11-08, so the billing block has not been hit yet | n/a | none |
| managed-nosql-store | private | 2026-11-08, 3ea4531 | green | same as message-queue | n/a | none |
| live-video-streaming | private | CI: 2026-05-06, 2071313; main head 67c976b (2026-11-11) never ran | failure | never green: 64 CI runs, all red, first 2026-05-04 | neither: Actions is switched off in the repository (`actions/permissions` enabled=false) | the 2026-05-06 run ended "Process completed with exit code 1" |
| dc-k8s-operator | private | no workflow, no run | none | n/a | n/a | repository has no `.github/workflows` |
| websocket-gateway | private (GitHub name) | n/a | n/a | n/a | n/a | GitHub name redirects to realtime-examples (renamed); the local folder is not a repository (EH-65) |

##### Local merge check vs CI

| Check | In scripts/merge-check.sh | In ci.yml | Note |
|---|---|---|---|
| Middleware typecheck (`tsc --noEmit`) | yes (line 36) | yes (middleware job, `npm run typecheck`) | same command |
| Portal typecheck | yes (line 37) | yes (portal job) | same command |
| Portal build before tests | no | yes (`npm run build && npm test`) | CI builds first |
| Portal tests | yes (line 72) | yes | same |
| Full middleware jest suite | yes (line 80, skipped by `--quick`) | yes, 3 shards, `JEST_MAX_WORKERS=3` | |
| Wire and write snapshot recapture against a private mock server on :3011 | yes (lines 39-65) | no | CI can only compare through the jest parity suites; stale snapshots need a human to run merge-check |
| Voice inventory rewrite plus `--check` | yes (line 68) | `--check` only (voice-inventory job) | CI never rewrites, so a stale inventory goes red after the push |
| Mock-core suites and authority-invalidation coverage (`--quick` path) | yes (line 77) | inside the full jest run | |
| Demo story check (`scripts/content/check-story.mjs`) | no | yes (shard 1) | CI-only |
| Doc links (`scripts/docs/check-links.mjs`, with `--self-check`) | no | yes (shard 1) | CI-only |
| Production bundle has no Node-only code (`portal/scripts/check-bundle-node-free.mjs`) | no | yes | CI-only |
| Dev server listens on loopback (`portal/scripts/check-dev-server.mjs`) | no | yes | CI-only |
| Infra tests (`infra` `npm test`) | no | yes | CI-only; merge-check never touches infra |
| Python agent tests (`agents/_shared`, `agents/tests`, `agents/devbox`, `agents/supervisor`) | no | yes | CI-only |
| `scripts/check-uuid-binds.mjs` | indirect (full jest) | indirect (full jest) | `middleware/src/providers/__tests__/document-uuid-binds.test.ts:13` runs it |
| `scripts/check-search-writers.mjs` | no | no | fails today, 9 writers (CI-8) |
| `scripts/check-tenant-manifest.mjs`, `scripts/tenant-manifest.test.mjs` | no | no | |
| `scripts/validate-*.sh` (11: agent-eval, component-discipline, deploy-bug-classes, honest-numbers, interviews, learning-loop, mock-floor, nav-parity, newsroom-removal, route-coverage, ui) | no | no | all manual |
| `scripts/audit-ui-dom.cjs` (portal `audit:ui`), `scripts/audit-ui-inheritance.cjs` and its test | no | no | manual |
| `portal` `journey:*` scripts (11) | no | no | need servers; manual |
| Python `test_*.py` files in `agents/assessment-drafter`, `agents/assessment-scorer`, `schema` | no | no | 18 files never run (DC-8) |
| `*.test.mjs` and `*.test.cjs` files under `scripts/` (deploy, docker, journeys, lib, avatars, demo, demos, loadtest) | no | no | 22 files never run (DC-8) |

##### Dependency repositories

Local `main` equals `origin/main` equals GitHub's head in all 12 repositories (checked with `git rev-parse` and `gh api repos/connorhoehn/<repo>/commits/main`), so nothing is unpushed and nothing is behind. "Pin" is what the app worktree names in `portal/package.json`, `middleware/package.json`, `infra/package.json` and their lockfiles; every vendored tarball's own `package.json` version and its lockfile integrity hash match.

| Repository | Branch checked out | Uncommitted (count, what) | Unpushed / behind GitHub | Extra branches, worktrees, stashes | Latest release | Portal pin | Pin is latest? |
|---|---|---|---|---|---|---|---|
| ui-components | main | 2: ` M .storybook/main.ts`, untracked `reference-sheets/` | none / none | 14 stale remote branches (108-146 commits behind, 7 hold commits not on main); worktree `ui-components-loops` (226 dirty entries); separate 1 GB clone `ui-components-2515` on `t49-second-release` (2.546.0, 24 behind); 3 stashes; 5 `recovery/` tags on GitHub | 2.551.0 (package.json, tag v2.551.0, CHANGELOG top) | portal: tarball 2.551.0 | yes |
| realtime-modules | main | 0 | none / none | worktree `realtime-modules-deck` (branch `deck-layout-model`, clean, contained in main); remote `feat/local-graph-notify` with open PR #1 since 2026-11-08 | 0.156.0 (package.json, tag, CHANGELOG) | portal and middleware: tarball 0.156.0 (same file) | yes, but its own CI never finished (EH-18) |
| platform-api | main | 0 | none / none | 4 `recovery/` tags on GitHub (public repo) | package.json 0.1.8; no release tags; CHANGELOG top is "Unreleased" (18 commits after the 0.1.8 commit c860f38) | not pinned; compose builds it from the sibling checkout | n/a |
| realtime-examples | main | 0 | none / none | none | package.json 0.2.14; tags `v4.1.0`, `realtime-modules-v*` (no 0.2.x tag); CHANGELOG top is "Unreleased" (3 guest-isolation security entries) | infra: `@connorhoehn/realtime-examples-cdk` tarball 0.1.0 (source `cdk/package.json` is 0.2.0); compose builds the gateway from the sibling checkout | no (cdk 0.1.0 vs 0.2.0) |
| pipeline-runtime | main | 0 on main; worktree `pipeline-runtime-handbuilt` (branch `handbuilt-local-jobs`, no upstream) has 7: CHANGELOG, README, package.json, package-lock.json modified; untracked 1.9.1 tarball, `src/local/`, `test/local/` | none / none | 2 stale remote branches (both merged) | 1.8.1 (tag v1.8.1); 1.9.0 and 1.9.1 exist only in the dirty worktree | not pinned by the app; platform-api pins 1.5.3 | n/a |
| event-catalog | main | 0 | none / none | none | package.json 0.10.8; newest tag v0.10.0; CHANGELOG top entries are 0.10.3, 0.10.4 (ascending order) | not pinned by the app; four repos pin 0.10.7 | n/a (pins are one behind) |
| distributed-core | main | 0 | none / none | 1 stash from 2026-05-31; remote `feat/sqlite-graph` (equals main) | 0.52.0 (tag v0.52.0) | middleware (and inside realtime-modules, message-queue): SHA 5ff83f5c = 0.51.2 | no |
| service-runtime | main | 0 | none / none | remote `feat/supervise-worker` (equals main), `release/v0.2.5` (1 ahead, 31 behind, 2026-08-16) | 0.8.0 (tag v0.8.0); 0.7.x untagged | middleware: SHA 6fb67add = 0.7.3 | no |
| message-queue | main | 0 | none / none | 2 `recovery/` tags on GitHub | package.json 0.7.0; newest tag v0.6.1 | middleware: tarball 0.7.0 | yes |
| managed-nosql-store | main | 0 | none / none | none | package.json 0.13.2; newest tag v0.12.0 | not pinned by the app | n/a |
| live-video-streaming | main | 0 | none / none | 7 open Dependabot PRs and branches (10-24 Nov; includes typescript 5.9.3 to 7.0.2, redis 5 to 8.1.0, checkout 4.4.0 to 7.0.1) | package.json 2.0.4; tags are build numbers (newest v27) | not pinned; compose builds from the sibling checkout | n/a |
| dc-k8s-operator | main | 0 | none / none | none | 0.30.0 (tag v0.30.0, 2026-05-22); head 2026-08-18; no workflow | not pinned | n/a |
| websocket-gateway | not a repository | 26 MB: 71 screenshots and a `.playwright-mcp` log folder, a stub `.git/info`, newest file 2026-09-10 | n/a | n/a | n/a | n/a | n/a |

Same-library-at-two-versions check: realtime-modules is 0.156.0 in both portal and middleware (one tarball, `file:../portal/vendor/...`); service-runtime and distributed-core use the same two SHAs in middleware, in the portal lockfile (through realtime-modules) and inside the message-queue tarball. No split pin found inside the app.

#### Repository hygiene (check 9)

##### Sensitive values in tracked files
| Kind of value | Files (count) | Where (file:line, up to 8, then "and N more") | Real or placeholder | Known (ledger row) or new |
|---|---|---|---|---|
| Cloud account id (lab account) inside `infra/` | 15 | locations given to the owner | Real | P-9 (the row says eight files) |
| Cloud account id (personal account, as a deny-list entry) inside `infra/` | 5 | locations given to the owner | Real | P-9 |
| Cloud account id outside `infra/` (lab account; the personal account as a deny-list entry in 4 of them) | 13 files, 58 lines | locations given to the owner | Real | New (EH-21) |
| Deployed resource names built from the account id (documents bucket, login domain, EKS cluster and IAM role ARNs, container registry host, AgentCore runtime ARN) | 9 | locations given to the owner | Real: they follow the naming in infra/lib/foundation-stack.ts:55 and infra/lib/authentication-stack.ts:95 | New (EH-21) |
| AI provider account user id | 1 file, 51 lines | locations given to the owner | Real | New (EH-22) |
| Owner's home directory path | 1 | middleware/test-support/bff-cluster-containers.py:39 | Real | New (EH-53) |
| Owner's full or first name as demo or fixture data | 15 | portal/prototypes/active-now/ChatPane.tsx:83, portal/prototypes/active-now/SocialRail.tsx:6, portal/prototypes/active-now/App.tsx:23, middleware/src/providers/__tests__/graph-proposals.test.ts:40, middleware/src/work-graph/__tests__/mapLocalCompute.test.ts:23, middleware/src/mock/__tests__/local-compute-fixtures.test.ts:242, portal/src/pages/local-compute/nodeLogLines.ts:6, schema/local_compute_schema.sql:21, and 7 more | Real name | New (EH-54) |
| Owner's machine hostname (the one in commit metadata) as a fixture label | 1 | portal/src/components/compute/__tests__/localMachines.test.ts:16 | Real | New (EH-54) |
| Employer's name (prose, and the old handle and package scope that embed it) | 5 files, 14 lines | docs/next-steps.md:15, docs/next-steps.md:460, docs/repo-consolidation.md:13, docs/ux-audit-ai-3d-storymaker-2026-11-08.md:22, middleware/src/mock/__tests__/fixtures/initiative-deck-archive.json:75, scripts/docker/prepare-libraries.mjs:37, scripts/docker/prepare-libraries.mjs:91, and 7 more lines | Real | New (EH-55) |
| Access-key-shaped literals | 2 | middleware/src/__tests__/config-capability-check.test.ts:172, middleware/src/lib/runbooks/__tests__/fixtures/bad.ts:127 | Placeholder: one is marked invalid, one is the cloud vendor's documentation example | n/a |
| Provider-API-key-shaped literals | 8 | middleware/src/lib/meeting-assistant/__tests__/live-session-say.test.ts:15, middleware/src/lib/meeting-assistant/__tests__/live-session.test.ts:10, middleware/src/routes/__tests__/voice.test.ts:50, middleware/src/routes/__tests__/voice-log.test.ts:42, middleware/src/routes/__tests__/voice-settings.test.ts:44, middleware/src/routes/__tests__/voice-sideband.test.ts:37, middleware/src/mock/__tests__/devbox-loop.test.ts:152, docs/milo-rebuild/VOICE-ASSISTANT-RESEARCH.md:120 | Placeholder: descriptive test text; a fake key that a secret-scanner test must reject; a URL slug that only looks like a key | n/a |
| Private key header | 1 | middleware/src/lib/__tests__/lab-cli-skills.test.ts:229 | Placeholder: header line only, no key body | n/a |
| JWT | 1 | middleware/src/routes/__tests__/runbook-files.test.ts:139 | Placeholder: the payload names a mock persona | n/a |
| Long literals assigned to secret-named variables | 90 hits, 27 checked by hand | agents/devbox/test_main.py:259, agents/devbox/test_microvm.py:64, middleware/src/lib/runbooks/__tests__/brief-contract.test.ts:21, middleware/src/lib/__tests__/realtime-gateway-live-authority.test.ts:17, infra/test/agentcore-runtime-stack.test.ts:447, portal/src/lib/realtimeToken.ts:21, schema/apply_all_seed.py:83, agents/_shared/db_credentials.py:40, and 82 more | Placeholder: test secrets, env var names, URLs, a random hex fixture | n/a |
| Tracked environment files | 5 | .env.example, .env.social.example, middleware/.env.example, portal/.env.example, portal/.npmrc | Placeholder: empty, flags, local compose service URLs; the npmrc only turns strict TLS on | n/a |
| Email addresses | about 30 | reserved example domains (324 hits); the app's own fictional domain, which is on a public TLD (40 hits, 21 addresses, 6 files under middleware/src, agents/devbox, notebooks and docs/microvm-runner-design.md) | Fictional; no real personal address in tracked files | New, polish (EH-68) |
| Private IPs, internal hostnames, user-pool ids, CDN domains, subnet and image ids | about 20 | middleware/src/lib/public-web-fetch.ts:12, infra/lib/social-media-stack.ts:733, docker-compose.yml:197, .env.social.example:75, scripts/document-workspace.mjs:30, infra/test/microvm-stacks.test.ts:22, infra/test/social-stacks.test.ts:393, middleware/src/mock/local-compute.ts:326, and more | Placeholder or generic (blocked ranges, local compose names) | n/a |
| Credential patterns anywhere in HEAD history (access keys, provider keys, GitHub and Slack tokens, private keys, three-part JWTs) | 9 commits | 533fa1670, c6c87b66f, ba7cbc05e, 1eefbf95e, b813b2d2a, 85202c8a8, 269c51241, cca3e50be, 3727cf636 | Placeholder: the same test fixtures as above; no live credential found in history | n/a |
| Sensitive-named files deleted since 1 October | 2 | dca8e2f33: docs/github-app-tokens-runbook.md, the removed DE-45 credentials note | Last versions hold no tokens, keys or paths; one 12-digit line and one address-shaped string were not classified | See Not covered |

##### Largest tracked files and build output
| Path or group | Size | Why it should or should not be tracked |
|---|---|---|
| Whole tree / history | 4,997 files, 75 MB; history reachable from HEAD about 817 MB packed (1.79 GB unpacked) | The history, not the tree, is what a clone pays (EH-24) |
| portal/vendor/ library tarballs (2 in HEAD) | 7.3 MB in HEAD; 164 versions, 472 MB, in history | Should not be git blobs: compressed tarballs do not delta, so each release adds about 7 MB to every clone for good (EH-24) |
| middleware/vendor/ and infra/vendor/ tarballs | 0.3 MB | Same cause, small |
| docs/design/*.png (15) | 10.2 MB (66 versions, 49 MB, in history) | Design reference sheets tracked on purpose; heavy for docs |
| portal/qa/*.png (18) | 2.9 MB | Output of portal/e2e/huddle-chat-polish.spec.ts:114; should be ignored (EH-67) |
| portal/public/fonts/deck/*.ttf (9) | 3.5 MB | Runtime fonts with their licences; fine |
| portal/public/avatars/photos/*.jpg (80) | 1.9 MB | Runtime assets, documented as generated fictional people with prompts and provenance (portal/public/avatars/photos/personas.json, scripts/avatars/portraits-2026-11-01.json); no real faces; fine |
| A recording of provider API sessions under `docs/` | 1.0 MB | Keep only if fully redacted |
| docs/voice-tool-inventory.json, middleware/src/mock/core/wire/snapshots/wire.json | 0.6 MB, 0.5 MB | Generated snapshots that tests compare; tracked on purpose |
| package-lock.json (portal, middleware, infra) | about 1 MB | Expected |
| portal/tsconfig.tsbuildinfo | 39 KB | Stale TypeScript build cache; no portal tsconfig enables incremental builds; should not be tracked (EH-67) |
| portal/e2e/fixtures/assets/recording-preview.mp4 | under 10 KB | The only video in HEAD or its history; a test fixture |
| History only: journey screenshots (2,720 JPG, 426 PNG under docs/*-journeys and docs/design) | 294 MB | Removed from HEAD but paid by every clone; headless app captures of demo data |
| History only: about 650 .log files and 11 .gz archives (docs/realtime-validation, docs/audit-loop/runs, outputs/cli/tune) | about 11 MB | Removed from HEAD; contents not scanned (Not covered) |

### Already known

- P-1: the owed deploy list names the access tenant schema; seen again from the code side (EH-2).
- P-6: one middleware task; several of the memory stores above (search index, queues, brokers marked "process-local") only matter once a second task exists.
- K-1: not re-checked.
- P-1 (no dated deployed-state record): still true; nothing in the tree records a deploy after October.
- P-2, P-3 (replay table and knowledge-base data sources owed in the next deploy): not checkable from the code; the replay table is wired (`infra/lib/middleware-service-stack.ts:1081`).
- P-7 (`REPLACE_ME` in `k8s/crds/middleware-workload.yaml`): still true (lines 35, 38); EH-36 extends it.
- P-9 (account ids in tracked `infra/` files): still true; `infra/scripts/deploy.sh:71` is one of them. The stray spec `portal/e2e/_tmp/shot.spec.ts` is gone.
- P-10 (a fresh clone needs private repositories or the vendored tarballs): still true; EH-30 adds the toolchain.
- D-3 (vendored CDK constructs 0.1.0 against 0.2.0 at the source): still true (`infra/package.json:14`; realtime-examples `cdk/package.json` 0.2.0).
- D-4 (local social images stale): not checkable without Docker.
- CI-6, CI-12 (native compile failure inside a git dependency): consistent with EH-30's cause.
- CI-7 (CI dependency token is the owner's CLI token): not checkable from the tree; the workflow needs `GH_PACKAGES_TOKEN` (`.github/workflows/ci.yml:39-53`).
- H-3 (`scripts/audit-loop/run.sh` points at missing files): still true; the folder still holds `install.sh`, `raw-scan.mjs`, `run.sh`.
- "Documents that now mislead" list: not re-checked; the new entries are in the table above.
- CI-2 (voice inventory goes stale on line moves): still true by reading. `scripts/voice/inventory.mjs:802-803` still picks the declaration nearest by line number and keeps a `stale` flag. Not re-run.
- CI-8 (`check-search-writers.mjs` fails with nine writers): not re-run. The script exists and `ci.yml` has no step for it, which matches the row's "add the check to CI".
- CI-9 (three validators failing): not re-run. `scripts/route-coverage-budget.txt` holds `0`, so any untested route fails the route-coverage validator; EH-41 lists routes I found never requested.
- CI-10 (Milo text judge not in CI): still true. `grep -c -i milo .github/workflows/ci.yml` prints 0.
- CI-13 (interviews journey self-check fails two steps): not re-run, because it runs the journey harness. `scripts/journeys/interviews.mjs` and its folder exist.
- H-3 (`scripts/audit-loop/run.sh` points at three missing files): still true. The three files are `scripts/validate-communication-plane.sh`, `scripts/audit-loop/sonnet-prompt.md`, `scripts/audit-loop/opus-prompt.md` (`run.sh:79,98,105`). The README marks the script "fixed" for one other path.
- C-22 (no `I3.11` judge piece): still true. `scripts/validate-interviews.d/` has no `I3.11` file.
- C-23 (`POST /interviews/:id/milo-intro` has no test): still true. A search of middleware tests for `milo-intro` finds 0 files.
- C-24: not checked.
- B-3: still true. Worktree `pipeline-runtime-handbuilt` on `handbuilt-local-jobs` (no upstream, same commit as main f44c0b0) has 7 uncommitted entries incl. `src/local/`, `test/local/` and a 1.9.1 tarball; newest file 2026-11-25 12:10. pipeline-runtime main is still 1.8.1.
- B-4: still true, with one stale detail. Worktree `ui-components-loops` has 226 dirty entries (136 tracked incl. deleted `dist/` files, 90 untracked), newest 2026-11-25, based on 2.543.0. The "renumber to 2.549.0" advice is stale: 2.549.0, 2.550.0 and 2.551.0 shipped on 2026-11-28; next free is 2.552.0.
- B-5: still true. `git status` in ui-components: ` M .storybook/main.ts` and untracked `reference-sheets/`.
- B-6: partly. The portal worktree on `codex/interview-tenant-fixes` is gone (not in `git worktree list` or `git branch -vv`). `origin/infra-interviews-milo-cloud` is still on GitHub (0 ahead, 766 behind). The release clone `ui-components-2515` still exists but is now 24 commits behind main, not level. The 3 ui-components stashes (2026-11-02) are still there. The main checkout still sits on `codex/milo-coding-film`, level with GitHub's main; local `main` is 36 behind (EH-65).
- CI-1: still true. All four chain repositories fail with "The job was not started because recent account payments have failed ...", 0 steps. Correction: realtime-examples' first zero-step run is 2026-11-10 (run 42752296084), the other three 2026-11-11; the last executed runs were 2026-11-08. message-queue and managed-nosql-store (private, green only on 2026-11-08) will hit the same block on their next push.
- CI-2: line 789-790 of `scripts/voice/inventory.mjs` still builds the declaration text with `${mt.line}`; I did not trace the stale check further.
- CI-6: still red and not re-run (platform-api not pushed since 2026-11-18). The cause is now known (EH-20).
- CI-7: not verifiable from here. `GH_PACKAGES_TOKEN` was set on all 12 repositories on 2026-11-08 and the portal's `npm ci` still passed on 2026-11-28.
- CI-8: still true today: 41 hooked, 22 exempt, 9 failing, the same nine writers.
- CI-9: not re-run. The three validators still exist and neither CI nor merge-check calls them (EH-45).
- CI-10: still true. ci.yml has no judge job.
- CI-12: could not re-find the 92071b525 failure (the only main run for that commit, 45908086021, is cancelled). Four other one-off test failures found (EH-51).
- CI-13: not checked (needs the journey harness).
- D-3: still true. `infra/package.json:14` vendors cdk 0.1.0; realtime-examples `cdk/package.json` is 0.2.0.
- D-4: not checked (needs Docker).
- D-5: still true. platform-api CHANGELOG top is "Unreleased"; head is still e029313; 18 commits after the 0.1.8 commit c860f38 by my count (ledger says 17).
- D-6: still true. platform-api pins pipeline-runtime fa4b0d38 = 1.5.3 and realtime-modules b5a8632b = 0.146.5 (and event-catalog a045aca3 = 0.10.7).
- D-7: still true. realtime-examples CHANGELOG "Unreleased" holds the guest-isolation security entries; head 3db0a544; no executed CI run since.
- D-8: still true. `frontend/package.json:28-29` pins realtime-modules 0.148.0 and ui-components 2.522.0.
- D-9: not checked (library behaviour).
- D-10: still true, with more. Actions is off (`actions/permissions` enabled=false), the repository was never green (64 red CI runs, last 2026-05-06). See EH-49.
- D-11: not checked (media-server code).
- D-12: still true. live-video-streaming `ui/package.json` pins ui-components 2.520.0 and realtime-modules 0.147.1; event-catalog `src/admin/package.json` pins 2.509.0.
- D-13: still true. platform-api, realtime-examples, realtime-modules and live-video-streaming pin event-catalog a045aca3 = 0.10.7; main is 0.10.8.
- D-14: still true that every repository pins distributed-core 0.51.2 (5ff83f5c) and service-runtime 0.7.3 (6fb67add), but "no consumer needs" 0.52.0 is no longer right: pipeline-runtime main already imports its sqlite subpath (EH-15).
- D-15: still true. dc-k8s-operator head c1f8047d9 is dated 2026-08-18 and the repository has no workflow.
- Section note: the dependency section's lead paragraph says ui-components 2.546.0 and realtime-modules 0.151.0; today they are 2.551.0 and 0.156.0.
- P-9 (account ids in `infra/`): still true, and larger than the row says. Today 18 tracked `infra/` files hold an account id (15 the lab id, 5 the personal id, 21 lines), not eight; 13 more files outside `infra/` hold one (EH-21).
- P-9 (stray spec with a machine path): no longer true. `portal/e2e/_tmp/` is neither tracked nor present; the folder is still not ignored (EH-56).
- P-9 (author address on a local hostname): still true in history, with 2,677 commits on `origin/main` from 9 May to 27 November. Fixed going forward: all 7 commits authored since 28 November, and all 10 committed since then, use a GitHub noreply address. The same history also carries a work address at the employer (EH-23).
- P-10 (a fresh clone needs private repositories or the vendored tarballs): still true, with 4 tarballs (7.6 MB) in HEAD; EH-24 covers what they cost in history.

### Coverage

This lane walked no pages and started no servers. "Roles walked" does not apply.

| Page or flow | Roles walked | Depth (walked / read only / not covered) | Notes |
|---|---|---|---|
| 1. Mock-only features: 122 route files, 91 providers, the store selectors | none | read only | Classified by script, then the stores with no second branch were read; the deploy code was searched for each store's variable |
| 2. Stubs in `portal/src` and `middleware/src` | none | read only | Every `TODO`, `HACK`, "coming soon", "not yet" and "stub" line read; "placeholder" hits not classified |
| 3. Unreachable pages, unlinked routes, flags | none | read only | Import walk from `portal/src/main.tsx`; routes parsed from `portal/src/App.tsx`; a link built from a variable does not show in the literal search |
| 4. Tests: skips, untested routes and pages, dead scripts | none | read only | From source and `jest --listTests`; no suite run. The per-route table lists only routes confirmed by search |
| 5. CI for the portal and each dependency repository | none | read only | Through `gh`; logs of failed runs read for the first error |
| 6. Dependency repositories: uncommitted and unpushed work, branches, pins | none | read only | No fetch; remote heads read through `gh` |
| 7. Running it fresh | none | read only | The README followed by reading; nothing installed or started |
| 8. Deploying it | none | read only | The CDK code and deploy script read; no synth, no deploy, no cloud call |
| 9. Repository hygiene | none | read only | Tracked files and history since 1 November searched by pattern, reported by location and kind only; history-only logs, archives and screenshots not opened |
| 10. Documents that mislead | none | read only | Paths and commands the documents name were tested for existence; prose claims checked where cheap |

### Not covered

- No real store was exercised: every row of the store table is from reading the provider, not from running it against Aurora, DynamoDB or Redis.
- The providers in the last row of the store table were classified by script (a mock switch and SQL in the same file) and not read one by one; a provider with a thin or wrong SQL half would not show.
- The 46 "placeholder" hits in the middleware and about 200 in the portal were not classified; most are input placeholders.
- Server-side settings of the Candidates tenant beyond the three flags listed (`middleware/src/lib/interviews/settings.ts` holds the full list).
- Nothing was installed, built, synthesized or deployed, so every "fails" above is read from code and configuration; the runtime effect of EH-1, EH-31, EH-32 and FD-9 is inferred.
- Whether `lz4` 0.6.5 actually fails to compile on Node 22 (EH-30) was not tested.
- Per-feature store selection was traced for runbooks, run reports, search, queues, call reactions and social chat only; other providers were assumed to use Aurora because they touch it, not traced one by one.
- The 19 deleted guides were not read from git history to judge which are still needed.
- Dead backticked paths in the "History" documents were counted but not reported per document: the counts are dominated by sibling-repository paths and abbreviations (`mw/`), and those documents are already labelled as history. The worst "History" offenders by raw count: `docs/next-steps.md` (178 of 456 checked), `docs/ux-audit-ai-3d-storymaker-2026-11-08.md` (72 of 96), `docs/audits/candidates-gap-audit-2026-11-20.md` (49 of 79).
- Bedrock model access and service quotas for a new account were not researched.
- `agents/` Python packaging (nine `pyproject.toml` files) and `notebooks/` were not walked.
- No suite was run, so the skip count (about 180 of about 184) is a source-based estimate. It does not expand `it.each` rows inside gated blocks (one table, 2 rows, was counted) or tests that other helpers register. The remainder of about 4 is probably those.
- Route-level coverage: a per-route (method and path) scan by string literals was unreliable where tests build URLs from constants or mount a router under another prefix (it wrongly flagged `assessment-document-workflows` and `devbox-profiles`, which do have tests). I report only routes confirmed by a fixed-string grep. The repo's own scanner (`middleware/src/mock/core/coverage/scan.ts`) was not run.
- Families whose only test is a shape snapshot (`middleware/src/mock/core/wire/snapshots`) or a route-coverage listing were not determined.
- Page mapping: routes come from `portal/src/App.tsx` only. "Visited" is a URL literal match in `portal/e2e` or `scripts/journeys`, so a page reached only by clicks shows as "nothing" or "inventory only". The 231 non-routed `.tsx` files under `pages/` were not mapped.
- Python tests: whether `boto3`-dependent skips trigger in CI was not checked. The 38 `infra` test files were not read beyond the `cdk-nag` skip.
- `k8s/`, `tools/` and `notebooks/` contain no tests that I found.
- `scripts/journeys/learning-loop.mjs:494` names `scripts/walk-plan.mjs`, which does not exist; I did not confirm whether it resolves against the installed audit skill, so it is not listed.
- Run logs older than GitHub's retention (April to September 2026 runs): for those only conclusions and the zero-step or exit-code annotations were read, so "code or account" for the 2026-04 to 2026-09 reds is partly inferred.
- Whether any red repository would pass once billing is restored: CI cannot execute, and I installed nothing and ran no suite. EH-15, EH-16 and EH-17 are predictions from the last executed runs plus the current files.
- The contents of the 9 `recovery/` tag commits (no secret scan) and the 7 ahead-by-one to three ui-components branches (squash-merged or not).
- Docker image state (D-4), the interviews journey self-check (CI-13), the validators' current counts (CI-9), library behaviour (D-9, D-11): need servers, Docker or long suites, all out of bounds.
- Whether `distributed-core`'s sqlite unit test has a skip guard I missed (a grep found none), and whether the portal's `npm ci` also compiles `lz4` (it passed on Node 22.23.5 on 2026-11-28, so the failure is not constant).
- Branch protection and Actions settings of the private repositories beyond `actions/permissions`; organisation-level billing details (only the annotation text was read).
- Contents of the history-only artefacts: about 650 logs and 11 .gz archives (docs/realtime-validation, docs/audit-loop/runs, outputs/cli/tune) and 3,146 journey screenshots were not opened or scanned, so they may still hold paths, ids or tokens.
- Whole-history scans of file content for account ids, names, email addresses and home paths: only the credential patterns covered all of HEAD history; home paths were scanned from 1 November; the hashes of the 5 commits since 1 November that touched account ids outside `infra/` were not recorded.
- The last versions of the two deleted credential docs: one 12-digit line and one address-shaped string were not classified.
- Local branches and other worktrees beyond HEAD and `origin/main` (public only if pushed), and GitHub-side settings (private-email push protection, secret-scanning alerts): not checked, since no outside call was allowed.
- Image and font metadata (EXIF, PNG text chunks); the QA screenshots and design sheets were not opened.
- Client names: there is no list to search for, so only the employer's name was checked.
- Line numbers for a few name hits (middleware/src/mock/github.ts; portal/prototypes/active-now/graphComponents.tsx, Inspector.tsx, attention.css) and for the fixture email addresses.
