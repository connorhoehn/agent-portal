#!/usr/bin/env bash
# deploy-roles.sh: the deploy's service-login step (ledger P-22).
#
# Runs `schema/apply_all_seed.py --roles-only` as the Aurora master secret: it
# re-applies service_roles.sql, graph_readonly_role.sql and
# row_level_security.sql, sets each login's password from the secret
# OrgIQ-Aurora minted for it, and asks PostgreSQL to confirm every boundary.
# Every statement is idempotent, so running it on every deploy is safe; it has
# to run after every migration, because the roles carry no default privileges.
#
# deploy.sh calls this after the schema migrations. On its own:
#   DEPLOY_ROLES_DRY_RUN=true infra/scripts/deploy-roles.sh   # print, no AWS call
#   AWS_REGION=us-east-1 infra/scripts/deploy-roles.sh        # apply
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
REGION="${REGION:-${AWS_REGION:-us-east-1}}"
if [[ -z "${MIGRATE_PY:-}" ]]; then
  if [[ -x "${REPO_ROOT}/.venv-synth/bin/python" ]]; then MIGRATE_PY="${REPO_ROOT}/.venv-synth/bin/python"; else MIGRATE_PY=python3; fi
fi

ARGS=(--roles-only)
if [[ "${DEPLOY_ROLES_DRY_RUN:-false}" == "true" ]]; then
  ARGS+=(--dry-run)
  echo "── Service logins (dry run: schema/apply_all_seed.py ${ARGS[*]}) ──"
else
  echo "── Service logins (schema/apply_all_seed.py ${ARGS[*]}) ──"
fi
cd "$REPO_ROOT"
AWS_REGION="$REGION" ENV_STACK_PREFIX="${ENV_STACK_PREFIX:-}" "$MIGRATE_PY" schema/apply_all_seed.py "${ARGS[@]}"
