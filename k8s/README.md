# k8s: an unfinished sketch, not a deploy path

These four custom resources describe the app to the distributed-core operator,
which is parked (ledger D-15). Nothing deploys them:

- the images are `:dev` placeholders that nobody builds or pushes;
- the middleware workload sets eight environment entries and no database,
  bucket, Cognito pool or table, so it would not start against real data;
- `SESSION_SIGNING_SECRET_ARN` and `POLICY_STORE_ID` in
  `crds/middleware-workload.yaml` are `REPLACE_ME` on purpose: the middleware
  refuses to start while either is (`securityPreconditions`). Fill them with
  the signing secret's ARN and the Verified Permissions policy store id before
  applying, or set `INSECURE_DEV_MODE` in a local overlay as the file's comment
  says.

The media server (live-video-streaming) answers `/api/metrics` only with its
admin or ops token as `Authorization: Bearer` unless `INSECURE_DEV_MODE=true`,
so a Prometheus scrape needs that token set as its `bearer_token`.

The cloud deploy is the CDK app in `infra/` (`infra/scripts/deploy.sh`). The
websocket gateway is deployed from its own repository (realtime-examples' Helm
chart), not from here.
