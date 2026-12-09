#!/usr/bin/env bash
# The check to run before merging a package into main (ledger rows CI-11, CI-12).
#
# It runs every step of .github/workflows/ci.yml that can run on a laptop without Docker or the cloud, plus the
# local-only steps (the snapshot recapture against a private mock server and the signed-out walk), cheapest first
# so a failure shows early. A CI step that cannot run here prints a loud SKIPPED line naming it; CI on GitHub
# stays the judge for those.
#
#   0. static checks (seconds): search writers, sensitive values, doc links, the Work demo story, route coverage,
#      component discipline, the Milo text judge offline and its tests
#   1. typecheck the middleware and the portal
#   2. recapture the wire and write snapshots against a mock middleware this script starts on its own port
#      (never the developer's own server; it does not persist pairings), the signed-out walk on the next port,
#      then rewrite the voice inventory, check it, and REPORT THE DRIFT: which generated files changed and what
#      changed in them (routes added or removed, answers or verdicts that moved, inventory rows re-decided)
#   3. the portal: tests, production build, no Node-only code in the bundle, dev server on loopback
#   4. infra tests; the Python agent tests when a Python 3.10+ with boto3, pydantic, numpy and requests is found
#   5. the durable stores against DynamoDB: only with MERGE_CHECK_DYNAMODB_ENDPOINT (a DynamoDB-wire emulator)
#   6. the full middleware suite
#
#   scripts/merge-check.sh                 everything
#   scripts/merge-check.sh --quick         the mock-core suites instead of the full middleware suite
#   scripts/merge-check.sh --no-capture    skip step 2's recapture and walk (the inventory is still checked)
#   scripts/merge-check.sh --accept-drift  recaptured files that differ from HEAD are reported, not failed
#   MERGE_CHECK_PORT=3011                  the port for step 2 (default 3011; the script refuses a port in use)
#   MERGE_CHECK_DYNAMODB_ENDPOINT=http://127.0.0.1:8000   run step 5 against that endpoint
#
# Drift fails the check by default: read the summary, commit the recaptured files with the package, run again.
# Exit 0 only when every step that ran passed and nothing it started is still listening.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${MERGE_CHECK_PORT:-3011}"
QUICK=0; CAPTURE=1; ACCEPT_DRIFT=0
for a in "$@"; do case "$a" in --quick) QUICK=1;; --no-capture) CAPTURE=0;; --accept-drift) ACCEPT_DRIFT=1;; *) echo "unknown option: $a" >&2; exit 2;; esac; done

L="$(mktemp -d -t merge-check)"   # this run's logs
FAILED=(); SKIPPED=()
START=$(date +%s)
step() { printf '\n== %s  (+%ss)\n' "$1" "$(( $(date +%s) - START ))"; }
ok() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED+=("$1"); }
skip() { printf '\n!!!!!!!! SKIPPED  %s\n!!!!!!!!          %s\n' "$1" "$2"; SKIPPED+=("$1 — $2"); }
listening() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1; }
# run <label> <log> <command...>: PASS or FAIL with the log's tail
run() { local label="$1" log="$L/$2"; shift 2; if "$@" >"$log" 2>&1; then ok "$label"; else bad "$label"; tail -n 15 "$log"; fi; }

step "0. static checks"
cd "$ROOT"
run "search writers hook the index or say why not (ci: voice-inventory)" search-writers.log node scripts/check-search-writers.mjs
run "sensitive values, the scanner's own tests (ci: shard 1)" sensitive-tests.log node --test scripts/tests/check-sensitive-values.test.mjs
if node scripts/check-sensitive-values.mjs >$L/sensitive.log 2>&1; then ok "sensitive values (ci: shard 1)"
else bad "sensitive values (file and line below; never the value)"; grep -v "^check-sensitive-values: ok" $L/sensitive.log | head -20; fi
run "doc links, self-check and every path (ci: shard 1)" doc-links.log bash -c 'node scripts/docs/check-links.mjs --self-check && node scripts/docs/check-links.mjs'
run "Work demo story (ci: shard 1)" story.log node scripts/content/check-story.mjs
run "route coverage: every route has a request(...) test (ci: shard 1)" route-coverage.log bash scripts/validate-route-coverage.sh
run "component discipline" component-discipline.log bash scripts/validate-component-discipline.sh
run "Milo text judge, offline, and its tests (ci: shard 1)" milo-judge.log bash -c 'cd middleware && OPENAI_API_KEY= npm run -s milo-judge:offline && OPENAI_API_KEY= npm run -s milo-judge:test'

step "1. typecheck"
run "middleware typecheck (ci: every shard)" tsc-mw.log bash -c 'cd middleware && npx tsc --noEmit'
run "portal typecheck (ci: portal)" tsc-portal.log bash -c 'cd portal && npx tsc --noEmit'

if [ "$CAPTURE" = 1 ]; then
  step "2. snapshots, recaptured against a private mock server on :$PORT"
  if [ -n "$(listening)" ]; then
    bad "port $PORT is in use; nothing was recaptured (set MERGE_CHECK_PORT, or pass --no-capture)"
  else
    LOG="$(mktemp -t merge-check-mock)"
    ( cd "$ROOT/middleware" && PORT="$PORT" VOICE_LOG_DIR="$(mktemp -d -t merge-check-voice)" SPEND_HOLDS_UNATTRIBUTED=allow DEV_OFFLINE=true \
        MOCK_AURORA=true MOCK_AGENTCORE=true MOCK_GUARDRAILS=true MOCK_CLOUDWATCH=true MOCK_QUEUE=true POLICY_STORE_ID= \
        SESSION_SIGNING_SECRET_ARN= COGNITO_USER_POOL_ID= COGNITO_CLIENT_ID= COGNITO_CLIENT_SECRET= COGNITO_DOMAIN= COGNITO_CALLBACK_URL= \
        NODE_ENV=development INSECURE_DEV_MODE=true AUTH_DEMO_MODE=true nohup npx tsx src/index.ts >"$LOG" 2>&1 & )
    up=0
    for _ in $(seq 1 45); do
      if curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" 2>/dev/null | grep -q 200; then up=1; break; fi
      sleep 2
    done
    if [ "$up" = 1 ]; then
      (cd "$ROOT/middleware" && WIRE_BASE_URL="http://127.0.0.1:$PORT" npx tsx src/mock/core/wire/capture.ts >$L/capture.log 2>&1) \
        && ok "snapshots recaptured ($(grep -E 'GET routes captured' $L/capture.log | sed 's/^wire: //'))" \
        || { bad "snapshot capture"; tail -n 15 $L/capture.log; }
    else
      bad "the mock server did not answer on :$PORT within 90 seconds"; tail -n 15 "$LOG"
    fi
    pid="$(listening)"; [ -n "$pid" ] && kill "$pid" 2>/dev/null
    for _ in 1 2 3 4 5; do [ -z "$(listening)" ] && break; sleep 1; done
    [ -z "$(listening)" ] && ok "nothing is left listening on :$PORT" || bad "a process is still listening on :$PORT (pid $(listening))"
  fi

  step "2b. signed-out walk: the strict local profile on :$((PORT + 1)), every route with no cookie (ledger P-20)"
  (cd "$ROOT" && STRICT_WALK_PORT=$((PORT + 1)) node scripts/walk-signed-out.mjs >$L/signed-out.log 2>&1) \
    && ok "signed-out walk ($(grep -E 'routes signed out' $L/signed-out.log | sed 's/^PASS  //'))" \
    || { bad "signed-out walk"; grep -E '^(FAIL|      )' $L/signed-out.log | head -20; }
else
  skip "snapshot recapture and signed-out walk" "--no-capture was passed"
fi

step "2c. voice inventory (ci: voice-inventory runs --check on the committed file)"
(node scripts/voice/inventory.mjs >$L/inventory.log 2>&1; node scripts/voice/inventory.mjs --check >>$L/inventory.log 2>&1) \
  && ok "voice inventory" || { bad "voice inventory (a new route needs a decision row in scripts/voice/inventory.mjs)"; grep -vE '^(OK|FAIL|wrote)' $L/inventory.log | head -12; }

step "2d. drift: the generated files against HEAD"
if node scripts/merge-check-drift.mjs; then ok "no drift in the snapshots or the inventory"
elif [ "$ACCEPT_DRIFT" = 1 ]; then ok "drift reported above (--accept-drift: commit the changed files with the package)"
else bad "drift: the recaptured files differ from HEAD (summary above); commit them with the package and run again, or pass --accept-drift"; fi

step "3. portal"
run "portal tests (ci: portal)" portal-test.log bash -c 'cd portal && npm test'
grep -E '^ℹ (pass|fail)' $L/portal-test.log | tr '\n' ' '; echo
run "portal production build (ci: portal)" portal-build.log bash -c 'cd portal && npm run build'
run "production bundle has no Node-only code (ci: portal)" bundle.log bash -c 'cd portal && node scripts/check-bundle-node-free.mjs'
run "dev server listens on loopback by default (ci: portal)" dev-server.log bash -c 'cd portal && node scripts/check-dev-server.mjs'

step "4. infra and the Python agents"
run "infra tests (ci: infra)" infra.log bash -c 'cd infra && npm test'
PY=""
for p in python3.13 python3.12 python3.11 python3.10 python3; do
  command -v "$p" >/dev/null 2>&1 || continue
  "$p" -c 'import sys, boto3, pydantic, numpy, requests; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1 && { PY="$p"; break; }
done
if [ -n "$PY" ]; then
  for d in agents/_shared agents/tests agents/devbox agents/supervisor; do
    run "Python $d (ci: agents)" "py-$(basename $d).log" bash -c "cd $d && $PY -m unittest discover"
  done
else
  skip "Python agent tests (ci: agents)" "no Python 3.10+ with schema/synth/requirements.txt installed (boto3, pydantic, numpy, requests)"
fi

step "5. durable stores against DynamoDB (ci: shard 1, 'Durable stores against DynamoDB Local')"
E="${MERGE_CHECK_DYNAMODB_ENDPOINT:-}"
if [ -n "$E" ]; then
  run "runbook and run-report stores on $E" dyn-runbook.log bash -c "cd middleware && JEST_MAX_WORKERS=3 RUNBOOK_CONTRACT_STORE=dynamo RUNBOOK_DYNAMODB_ENDPOINT=$E npm test -- 'runbook|run-report|brief|learning|obstacle|debrief'"
  run "Access store on $E" dyn-access.log bash -c "cd middleware && JEST_MAX_WORKERS=3 ACCESS_CONTRACT_STORE=dynamo ACCESS_DYNAMODB_ENDPOINT=$E npm test -- access"
  run "design review store on $E" dyn-design-review.log bash -c "cd middleware && JEST_MAX_WORKERS=3 DESIGN_REVIEW_CONTRACT_STORE=dynamo DESIGN_REVIEW_DYNAMODB_ENDPOINT=$E npm test -- 'design-review|search.test'"
else
  skip "durable stores against DynamoDB Local (ci: shard 1)" "needs Docker; set MERGE_CHECK_DYNAMODB_ENDPOINT to a DynamoDB-wire emulator to run it here"
fi

if [ "$QUICK" = 1 ]; then
  step "6. the repo-wide check suites (--quick: not the full middleware suite)"
  skip "full middleware suite (ci: three shards)" "--quick was passed"
  (cd "$ROOT/middleware" && npx jest src/mock/core src/lib/gateway/__tests__/authority-invalidation-coverage.test.ts >$L/jest.log 2>&1)
else
  step "6. the full middleware suite (about ten minutes; ci: three shards)"
  (cd "$ROOT/middleware" && npm test >$L/jest.log 2>&1)
fi
if [ $? = 0 ]; then ok "middleware tests ($(grep -E '^Tests:' $L/jest.log | sed 's/^Tests: *//'))"
else bad "middleware tests"; grep -E '^FAIL |^Tests:' $L/jest.log | sort -u | head -20; fi

step "result (logs in $L)"
git status --short -- docs/voice-tool-inventory.json middleware/src/mock/core/wire/snapshots | sed 's/^/changed: /'
if [ "${#SKIPPED[@]}" -gt 0 ]; then printf 'SKIPPED (%d), CI on GitHub judges these:\n' "${#SKIPPED[@]}"; printf '  %s\n' "${SKIPPED[@]}"; fi
if [ "${#FAILED[@]}" = 0 ]; then echo "ALL PASS (of the steps that ran)"; exit 0; fi
printf 'FAILED (%d):\n' "${#FAILED[@]}"; printf '  %s\n' "${FAILED[@]}"; exit 1
