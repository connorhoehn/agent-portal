#!/usr/bin/env bash
# Runs the middleware's real-PostgreSQL suites (ledger CI-14) against one throwaway
# PostgreSQL 16 container, then prints a pass/fail line per suite.
#
#   scripts/test-real-stores.sh            # start or reuse the container, run every suite
#   scripts/test-real-stores.sh spend      # only suites whose file name contains "spend"
#   scripts/test-real-stores.sh --down     # stop and remove the container, nothing else
#
# The container is the only thing this script starts or removes. It is named
# $REAL_STORES_CONTAINER (default ci14-pg) and carries the label
# orgiq.validation=real-stores; the suites refuse a container without that label, and
# this script refuses to reuse or remove a same-named container without it. No host
# port is published: the suites reach PostgreSQL with `docker exec … psql`. Each suite
# loads the schema files it needs (from schema/) into its own schema or database and
# resets it first, so a re-run on the same container starts clean.
#
# Python: set PYTHON to a 3.10+ interpreter (macOS python3 is 3.9 and cannot import the
# agents), e.g. PYTHON=.venv-synth/bin/python.
#
# Not run here: the interviews real-Docker suite (REAL_DOCKER_RUNS, it starts sandbox
# containers of its own) and the recording-search acceptance (it needs a live URL).
#
# ORGIQ_DOCKER overrides the docker command, e.g. ORGIQ_DOCKER='colima ssh -- sudo docker'.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME="${REAL_STORES_CONTAINER:-ci14-pg}"
LABEL="real-stores"
IMAGE="${REAL_STORES_IMAGE:-pgvector/pgvector:pg16}"  # the schema needs the vector extension
read -r -a DOCKER <<<"${ORGIQ_DOCKER:-docker}"

label_of() { "${DOCKER[@]}" inspect --format '{{index .Config.Labels "orgiq.validation"}}' "$NAME" 2>/dev/null || true; }

if [[ "${1:-}" == "--down" ]]; then
  if [[ -z "$("${DOCKER[@]}" ps -a -q --filter "name=^${NAME}$")" ]]; then echo "no container $NAME"; exit 0; fi
  [[ "$(label_of)" == "$LABEL" ]] || { echo "refusing: $NAME is not labelled orgiq.validation=$LABEL" >&2; exit 1; }
  "${DOCKER[@]}" stop "$NAME" >/dev/null && "${DOCKER[@]}" rm "$NAME" >/dev/null
  echo "removed $NAME"; exit 0
fi
FILTER="${1:-}"

# Start, restart or reuse the container — only ever our own labelled one.
if [[ -n "$("${DOCKER[@]}" ps -a -q --filter "name=^${NAME}$")" ]]; then
  [[ "$(label_of)" == "$LABEL" ]] || { echo "refusing: a container named $NAME exists without the label orgiq.validation=$LABEL" >&2; exit 1; }
  [[ "$("${DOCKER[@]}" inspect --format '{{.State.Running}}' "$NAME")" == "true" ]] || "${DOCKER[@]}" start "$NAME" >/dev/null
  echo "reusing $NAME"
else
  "${DOCKER[@]}" run -d --name "$NAME" --label "orgiq.validation=$LABEL" \
    -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=orgiq_validation "$IMAGE" >/dev/null
  echo "started $NAME ($IMAGE)"
fi
for _ in $(seq 1 60); do
  "${DOCKER[@]}" exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -q && break
  sleep 1
done
"${DOCKER[@]}" exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -q || { echo "$NAME did not become ready" >&2; exit 1; }
# The official image's init restarts the server once; wait for the database the suites use.
for _ in $(seq 1 30); do
  "${DOCKER[@]}" exec "$NAME" psql -X -q -U postgres -d orgiq_validation -c 'SELECT 1' >/dev/null 2>&1 && break
  sleep 1
done
# Extensions live in public, as on a real cluster. Otherwise the first suite's
# CREATE EXTENSION puts them in its own acceptance schema and every later suite,
# whose search_path does not name that schema, cannot see the vector type.
for db in postgres orgiq_validation; do
  "${DOCKER[@]}" exec "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$db" \
    -c 'CREATE EXTENSION IF NOT EXISTS vector SCHEMA public; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA public;' >/dev/null
done

# suite file (under middleware/src) and the env switch that un-skips it; every suite
# also gets its own *_CONTAINER variable, set to $NAME below.
SUITES=(
  "providers/__tests__/spend-ledger-postgres.test.ts SPEND_LEDGER"
  "providers/__tests__/spend-holds-postgres.test.ts SPEND_HOLDS"
  "providers/__tests__/budget-periods-postgres.test.ts BUDGET_PERIODS"
  "providers/__tests__/run-controls-postgres.test.ts RUN_CONTROLS"
  "providers/__tests__/agent-job-attempts-postgres.test.ts JOB_ATTEMPTS"
  "providers/__tests__/work-documents-postgres.test.ts WORK_DOCUMENTS"
  "providers/__tests__/work-documents-workspace-postgres.test.ts WORK_DOCUMENTS"
  "lib/__tests__/migrate-work-comments-postgres.test.ts PAGE_THREAD"
  "lib/access/__tests__/access-postgres.test.ts ACCESS"
  "lib/interviews/__tests__/interviews-postgres.test.ts INTERVIEWS"
)

cd "$ROOT/middleware"
LOG_DIR="${TMPDIR:-/tmp}/test-real-stores"
mkdir -p "$LOG_DIR"
SUMMARY=()
FAILED=0
for entry in "${SUITES[@]}"; do
  read -r file key <<<"$entry"
  [[ -z "$FILTER" || "$file" == *"$FILTER"* ]] || continue
  log="$LOG_DIR/$(basename "$file" .test.ts).log"
  set +e
  env "REAL_${key}_POSTGRES=1" "ORGIQ_${key}_POSTGRES_CONTAINER=$NAME" \
    node node_modules/.bin/jest --config jest.config.cjs --runInBand "src/$file" >"$log" 2>&1
  code=$?
  set -e
  counts="$(grep -E '^Tests:' "$log" | tail -n 1 | sed 's/^Tests: *//')"
  [[ -n "$counts" ]] || counts="(no test count: see $log)"
  if [[ $code -eq 0 ]]; then status=PASS; else status=FAIL; FAILED=$((FAILED + 1)); fi
  if grep -qE 'skipped' <<<"$counts" && ! grep -qE 'passed|failed' <<<"$counts"; then status=SKIPPED; FAILED=$((FAILED + 1)); fi
  line="$(printf '%-8s %-60s %s' "$status" "$file" "$counts")"
  SUMMARY+=("$line")
  echo "$line"
done

# The two Python suites on the same container: the migration runner (DE-20) and the
# row-level-security proof. They need Python 3.10 or newer ($PYTHON, default python3;
# the repo's .venv-synth is 3.11). Each creates and drops its own database.
PY_SUITES=(
  "test_migrate_postgres MIGRATE"
  "test_row_level_security_postgres RLS"
)
PYTHON="${PYTHON:-python3}"
cd "$ROOT/schema"
for entry in "${PY_SUITES[@]}"; do
  read -r mod key <<<"$entry"
  [[ -z "$FILTER" || "$mod" == *"$FILTER"* ]] || continue
  log="$LOG_DIR/$mod.log"
  if ! "$PYTHON" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    line="$(printf '%-8s %-60s %s' SKIPPED "schema/$mod.py" "needs Python 3.10+: set PYTHON")"
    FAILED=$((FAILED + 1))
  else
    set +e
    env PYTHONPATH="$ROOT" "REAL_${key}_POSTGRES=1" "ORGIQ_${key}_POSTGRES_CONTAINER=$NAME" ORGIQ_DOCKER="${ORGIQ_DOCKER:-docker}" \
      "$PYTHON" -m unittest "$mod" >"$log" 2>&1
    code=$?
    set -e
    counts="$(grep -E '^(Ran|OK|FAILED)' "$log" | tr '\n' ' ')"
    if [[ $code -eq 0 ]]; then status=PASS; else status=FAIL; FAILED=$((FAILED + 1)); fi
    line="$(printf '%-8s %-60s %s' "$status" "schema/$mod.py" "$counts")"
  fi
  SUMMARY+=("$line")
  echo "$line"
done

echo
echo "Real-store suites on $NAME (logs in $LOG_DIR):"
printf '%s\n' "${SUMMARY[@]}"
echo "The container is left running; scripts/test-real-stores.sh --down removes it."
[[ $FAILED -eq 0 ]] || { echo "$FAILED suite(s) failed or were skipped"; exit 1; }
echo "ALL PASS"
