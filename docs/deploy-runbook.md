# Deploy runbook

This is the order for a deploy of the agent portal to AWS, first deploy or later
ones. It collects the steps that used to live only in `infra/SECURITY-NOTES.md`,
`docs/next-steps.md` and the ledger (row P-22). Run everything from the deploy
machine, from a clean checkout of `main`, in the account and region named by
`infra/environments/<env>.json`.

The deploy script (`infra/scripts/deploy.sh`) and the orchestrator that drives it
(`node scripts/deploy/orchestrate.mjs`) do most of this on their own. The steps
below say which parts they do and which parts are still done by hand.

## Before you start

1. Confirm the credentials. `aws sts get-caller-identity` must print the account
   in the environment file. `deploy.sh` refuses any other account before it
   changes anything, but check first so you do not find out halfway through.
2. Read the plan. `DEPLOY_PLAN_ONLY=true ./infra/scripts/deploy.sh` prints the
   stacks it would deploy, the context it inferred, every change and every
   replacement, and changes nothing. A replacement you did not expect is a stop.
3. Read the service-login step without running it:
   `DEPLOY_ROLES_DRY_RUN=true infra/scripts/deploy-roles.sh`. It lists the role
   files it will apply and the secret each login's password comes from, and makes
   no AWS call.
4. Create any secrets a feature flag needs before the deploy that turns it on
   (for example `<prefix>/openai/api-key` for `-c voice=true` or
   `-c meetingAssistant=true`; see `infra/SECURITY-NOTES.md`). Stacks import
   these by name and never create them.

## The deploy, in order

1. **OrgIQ-Foundation first.** It holds the signed-request replay table
   (`<prefix>-signed-request-replay`). The middleware and the agent runtimes that
   verify signed invokes name that table and refuse every signed request while it
   is missing, so Foundation must be live before either of them deploys. On a
   first deploy, `./infra/scripts/deploy.sh OrgIQ-Foundation`.

2. **OrgIQ-Aurora.** On a first deploy, deploy it on its own
   (`./infra/scripts/deploy.sh OrgIQ-Aurora`). It turns on deletion protection
   and mints one login secret per service. When the stack is new, `deploy.sh`
   runs the baseline schema migration and then the service logins right after
   `cdk deploy`, so the database is ready before any service that uses it.

3. **Schema migrations.** When Aurora is already live, `deploy.sh` runs
   `python -m schema.migrate apply --schema-only` before `cdk deploy`. That
   includes `schema/spend_ledger_schema.sql`, which budgets read. A data
   migration marked `before: middleware` that has not been applied stops a deploy
   that includes the middleware, and prints its plan, approve and apply commands.
   `DEPLOY_MIGRATE=false` skips migrations on purpose.

4. **Service logins (the roles step).** Right after the migrations, `deploy.sh`
   runs `infra/scripts/deploy-roles.sh`, which runs
   `schema/apply_all_seed.py --roles-only` as the master secret. It re-applies
   `service_roles.sql`, `graph_readonly_role.sql` and `row_level_security.sql`,
   sets each login's password from its secret, and asks PostgreSQL to confirm
   each boundary. It is idempotent. It has to follow every migration, because
   the roles carry no default privileges: a table a migration adds is invisible
   to the middleware until this runs. If it fails, the deploy stops before the
   middleware. `DEPLOY_ROLES=false` skips it on purpose; the escape for one
   deploy is `-c dbMasterSecret=true`, which runs the middleware on the master
   secret.
   Note that `schema/load_schema.py` reads the cluster from the stack named
   `OrgIQ-Aurora`; an environment with another stack prefix needs that changed
   before this step can find its cluster.

5. **Spend ledger backfill.** After `spend_ledger_schema.sql` is applied and
   before the new middleware starts, run
   `npx tsx src/lib/backfill-spend-ledger.ts --dry-run` from `middleware/`, read
   it, then run it without `--dry-run`. It is idempotent. If the cluster cannot
   be backfilled before the deploy, deploy once with `-c spendLedger=dual`, read
   the drift log, and drop the override on the next deploy.

6. **The agents and their runtimes.** Build the agent images and deploy
   OrgIQ-AgentCoreRuntime (the orchestrator's `runtimes` phase). They need the
   replay table from step 1.

7. **The knowledge base.** OrgIQ-KnowledgeBase now has one S3 data source per
   tenant prefix (`tenants/kb-prefixes.json`). On an environment that already
   had the single data source, the deploy replaces it and drops the vectors it
   indexed. Then, in order:
   1. Backfill the tenant metadata: `python3 schema/backfill_kb_tenant_metadata.py --bucket <documents bucket>`
      prints the plan; add `--apply` to write the sidecars, and
      `--prefix TENANT=PREFIX` for each prefix registered in `/admin/knowledge`.
   2. Move any document outside every declared prefix under one, or it stays
      unindexed.
   3. Start one ingestion job per data source (the `TenantDataSources` output),
      one at a time.
   4. Re-point the registry's default row (the corpus load, or adoption in
      `/admin/knowledge`).
   Moving the knowledge base to its own login replaces it; until it is rebuilt,
   deploy with `-c kbMasterSecret=true` (see `infra/SECURITY-NOTES.md`).

8. **The middleware and the portal.** Build the middleware image and deploy
   OrgIQ-MiddlewareService and OrgIQ-Portal (the orchestrator's
   `middleware-image` and `middleware-portal` phases). Because `deploy.sh` runs
   steps 3 and 4 first whenever Aurora is live, the task starts on the migrated
   schema with a working login.

9. **Publish the portal and close the loops.** `scripts/portal-publish.mjs`,
   then the second passes that read the live portal URL: OrgIQ-Authentication and
   the middleware again, then the runtimes again for their callback secrets (the
   orchestrator's `portal-publish`, `auth-urls` and `runtime-callbacks` phases).
   Social, documents and devbox follow when the environment turns them on.

10. **Verify.** `GET <portal URL>/health` must answer 200. The orchestrator's
    `verify` phase checks it along with ECS desired against running and every
    runtime reporting READY.

## What the health check now tells you

`/health` is the check the load balancer and the deploy's verify step read. It
answers 503 when the configured datastore cannot be reached: Aurora (unless its
mock is on), and each durable DynamoDB table the task is configured for (Access,
runbooks, design reviews). The body names the failed check, for example
`{"status":"degraded","failed":["datastore"]}`; a caller on the task itself sees
the reason too, such as `Aurora: not authorized for the Data API` or
`runbook table <name>: table not found`. The probe gives up after three seconds
and the route reads its cached answer, so the check itself never hangs.

So a deploy whose middleware cannot log in now shows up as unhealthy targets and
a failed verify, not as "Deploy complete". When that happens:

1. Run `curl -s localhost:3001/health` from inside the task (ECS exec) and read
   the `datastore` error.
2. `not authorized` or a login failure: the service-login step did not run or
   failed. Run `python3 schema/apply_all_seed.py --roles-only`, then force a new
   deployment of the middleware service.
3. `table not found` on a DynamoDB table: the stack that owns it is not deployed,
   or the task names the wrong table.
4. `Aurora is resuming from idle`: wait a minute; the next check recovers.

`/api/health`, which the portal's status line reads, keeps the runtime profile's
verdict: on the default profile it answers 200 "degraded" so the status line
still has the details to show.

## Known gaps in this deploy

- **Pipeline queues ride the document workspace's queue only when asked.** By
  default the middleware task sets no message-queue URL, so pipeline queues run
  in process and a queued job is lost when the task restarts. The transport is
  built and tested: the middleware reads the queues through message-queue's
  HTTP client whenever `MESSAGE_QUEUE_URL` is set and `MOCK_QUEUE` is off, and
  one contract suite (`middleware/src/lib/__tests__/pipeline-queue-contract.test.ts`)
  holds the in-process queue and the HTTP client against a fake of the service
  to the same behaviour. To turn it on, add `"pipelineQueues": true` to the
  `documentWorkspace` context (it needs `deployDocumentWorkspace=true`). The
  stack then gives the middleware `MESSAGE_QUEUE_URL` (the workspace's
  `workspace-mq` Cloud Map name, port 3000), `MOCK_QUEUE=false` and the queue's
  signing secret, admits `orgiq-middleware` to the queue's allowed services,
  and opens port 3000 from the middleware only (`infra/lib/document-workspace.ts`).
  Still to do on the deploy machine:
  1. Deploy with `pipelineQueues` on, then from inside the middleware task
     check `curl -s localhost:3001/api/health`: the `messageQueue` check should
     pass, not read "pipeline queues are in-process, not durable".
  2. Only then set `ORGIQ_RUNTIME_PROFILE=durable` on the task. The profile also
     requires the other durable stores, so read `/api/health` for any other
     provider it names before you leave it on.
  3. The library's `MessageQueueTask` lists its allowed callers itself; the
     stack overrides that list. When realtime-examples-cdk takes an extra
     callers option, move `orgiq-middleware` there and drop the override.
  4. Without the document workspace there is no queue service in the stack;
     a standalone message-queue service (the same `MessageQueueTask` with its
     own table) is the remaining CDK work for that case.
  Locally, `docker-compose.yml` passes `MESSAGE_QUEUE_URL`,
  `MESSAGE_QUEUE_AUTH_SECRET` and `MOCK_QUEUE` through to the middleware;
  all three empty keep the in-process queue.
- **The service logins have no default privileges.** Every later migration that
  adds a table needs step 4 again. `deploy.sh` does that, but a migration run by
  hand outside the deploy must be followed by
  `python3 schema/apply_all_seed.py --roles-only`.
