# k8s: an unfinished sketch, not a deploy path

These four custom resources describe the app to the distributed-core operator,
which is parked (ledger D-15). Nothing deploys them:

- the images are `:dev` placeholders that nobody builds or pushes;
- the middleware workload sets eight environment entries and no database,
  bucket, Cognito pool or table, so it would not start against real data;
- some values are still `REPLACE_ME` (ledger P-7).

The cloud deploy is the CDK app in `infra/` (`infra/scripts/deploy.sh`). The
websocket gateway is deployed from its own repository (realtime-examples' Helm
chart), not from here.
