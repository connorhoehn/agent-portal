#!/usr/bin/env bash
# deploy.sh — safe wrapper around `cdk deploy --all`
#
# Detects and removes orphaned AWS resources that block CDK stack creation
# (left behind by a previous destroy with RETAIN policies or partial failures).
#
# Usage:
#   ./scripts/deploy.sh                        # deploy all stacks
#   ./scripts/deploy.sh OrgIQ-Aurora           # deploy one stack
#   ./scripts/deploy.sh --context key=value    # pass extra CDK args
#   ENV=pv1 ./scripts/deploy.sh                # another environment file (infra/environments/pv1.json)
#   DEPLOY_PLAN_ONLY=true ./scripts/deploy.sh [Stack] [--context k=v]
#                                              # infer, select, diff and print; change nothing

set -euo pipefail

# Always run from the infra/ directory so CDK can find cdk.json
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}/.."

# The CDK binary, resolved ONCE and never through a bare `npx`.
#
# WHY. The executable is `cdk` but the package is `aws-cdk`. A bare `npx cdk`
# outside this directory does not find the local binary and offers to install
# the unrelated registry package literally named `cdk` -- an interactive prompt
# in a non-interactive script. Answer anything but `y` and npm cancels; answer
# `y` and you get a stranger's package, which then dies on `--app is required`.
# Both happened, on a teardown path, and neither failed until after the
# pre-drain had already deleted real infrastructure.
#
# `--no-install` is the load-bearing flag: it makes a missing dependency an
# immediate loud error instead of a silent trip to the registry.
if [[ -x "node_modules/.bin/cdk" ]]; then
  CDK=("node_modules/.bin/cdk")
else
  CDK=(npx --no-install cdk)
fi
if ! "${CDK[@]}" --version >/dev/null 2>&1; then
  echo "✗ aws-cdk is not installed here. Run 'npm ci' in infra/ first." >&2
  exit 1
fi

# ── Environment (DE-17) ───────────────────────────────────────────────────
# The account, region, resource prefix and stack-id prefix come from
# infra/environments/${ENV}.json (default: lab), through the same loader
# bin/app.ts uses. There are no PREFIX or region defaults here: a PREFIX that
# disagrees with the file is an error, not an override.
ENV_NAME="${ENV:-lab}"
if ! ENV_OUT=$(node --require ts-node/register scripts/print-environment.ts "$ENV_NAME"); then
  exit 1
fi
while IFS='=' read -r _k _v; do
  case "$_k" in
    ENV_ACCOUNT) ENV_ACCOUNT="$_v" ;;
    ENV_REGION) ENV_REGION="$_v" ;;
    ENV_PREFIX) ENV_PREFIX="$_v" ;;
    ENV_STACK_PREFIX) ENV_STACK_PREFIX="$_v" ;;
  esac
done <<< "$ENV_OUT"
if [[ -n "${PREFIX-}" && "${PREFIX}" != "$ENV_PREFIX" ]]; then
  echo "✗ PREFIX=${PREFIX} disagrees with environment '${ENV_NAME}' (prefix '${ENV_PREFIX}'). Edit infra/environments/${ENV_NAME}.json, or run with ENV=<name>." >&2
  exit 1
fi
PREFIX="$ENV_PREFIX"
REGION="$ENV_REGION"
STACK_PREFIX="${ENV_STACK_PREFIX}-"
export AWS_DEFAULT_REGION="$REGION" AWS_REGION="$REGION"
ENV_CONTEXT=(--context "env=${ENV_NAME}")
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
# Refuse before anything is swept, deleted or deployed: credentials for another
# account (the personal 264161986065 above all) must not touch this fleet.
if [[ "$ACCOUNT" != "$ENV_ACCOUNT" ]]; then
  echo "✗ The current AWS credentials are for account ${ACCOUNT}, but environment '${ENV_NAME}' is ${ENV_ACCOUNT}. Nothing was changed." >&2
  exit 1
fi
CDK_ARGS=("$@")

echo "╔══════════════════════════════════════════════════════════╗"
echo "║  OrgIQ Deploy — ${ENV_NAME} / ${REGION} / ${ACCOUNT}"
echo "╚══════════════════════════════════════════════════════════╝"
echo ""

# ──────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────

s3_empty() {
  local bucket="$1"
  local err count
  err=$(mktemp)
  count=$(aws s3api list-objects-v2 --bucket "$bucket" --query 'length(Contents)' --output text 2>"$err" || echo "ERROR")
  if grep -q "NoSuchBucket" "$err" 2>/dev/null; then
    rm -f "$err"; return 1  # bucket already gone — skip deletion
  fi
  rm -f "$err"
  [[ "$count" == "0" || "$count" == "None" || "$count" == "ERROR" ]]
}

dynamo_empty() {
  local table="$1"
  local count
  count=$(aws dynamodb describe-table --table-name "$table" --query 'Table.ItemCount' --output text 2>/dev/null || echo "error")
  [[ "$count" == "0" || "$count" == "error" ]]
}

# Terminal CloudFormation status of a stack, or NOT_FOUND if no such stack
# exists. Used by the post-deploy reconciliation and the KB race detector — a
# describe that fails (stack absent, or unreadable) collapses to NOT_FOUND.
stack_status() {
  aws cloudformation describe-stacks --stack-name "$1" --region "$REGION" \
    --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo "NOT_FOUND"
}

# ──────────────────────────────────────────────────────────────────
# 1. Orphaned S3 buckets
# ──────────────────────────────────────────────────────────────────
# DEPLOY_PLAN_ONLY=true: everything up to `cdk deploy` runs and prints (the
# live inference, the stack selection with its dependencies and readers, the
# replacement pre-flight and the diff), and nothing in the account changes:
# each sweep's delete says what it would have done (on fd 3, which no
# redirect below swallows), and the script exits before migrations or deploy.
PLAN_ONLY=false
[[ "${DEPLOY_PLAN_ONLY:-false}" == "true" ]] && PLAN_ONLY=true
exec 3>&1
act() { if $PLAN_ONLY; then echo "    (plan only, not run) $*" >&3; else "$@"; fi; }
$PLAN_ONLY && { echo "── PLAN ONLY: nothing in the account will change ──"; echo ""; }

echo "── Checking for orphaned S3 buckets ──"

S3_BUCKETS=(
  "${PREFIX}-documents-${ACCOUNT}-${REGION}"
  "${PREFIX}-artifacts-${ACCOUNT}-${REGION}"
  # OrgIQ-Portal (deployPortal=true). DESTROY with its own emptier, so an
  # orphan only follows a failed stack delete — but a fixed name all the same.
  "${PREFIX}-portal-${ACCOUNT}-${REGION}"
)

for bucket in "${S3_BUCKETS[@]}"; do
  if aws s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    # Ownership FIRST, by asking CloudFormation — the same authority check the
    # ECR section uses, for the same reason: this loop had none, so every
    # deploy pass after OrgIQ-Foundation came up deleted its (empty) buckets
    # while the stack went on reporting CREATE_COMPLETE. The synth corpus then
    # failed with NoSuchBucket against a bucket CFN swore existed. An empty
    # bucket a live stack owns is not an orphan; it is a bucket nobody has
    # written to yet.
    OWNER=$(aws cloudformation describe-stack-resources \
      --physical-resource-id "$bucket" \
      --query 'StackResources[0].StackName' --output text 2>/dev/null || echo "")
    if [[ -n "$OWNER" && "$OWNER" != "None" ]]; then
      echo "  Bucket ${bucket} is owned by stack '${OWNER}' — skipping"
    elif s3_empty "$bucket"; then
      echo "  Removing empty orphan bucket: s3://${bucket}"
      act aws s3 rb "s3://${bucket}" --force
    else
      # Naming the consequence matters: this is not advisory. The bucket is
      # orphaned (its stack is gone) but the NAME is still taken, so the
      # Foundation create that follows will fail on it. Say so, with the
      # command, rather than leaving a warning that reads as optional.
      echo "  ⚠️  Bucket s3://${bucket} is NOT empty — skipping deletion"
      echo "      Its stack (${STACK_PREFIX}Foundation / ${STACK_PREFIX}Portal) will FAIL to create this bucket while the name is taken."
      echo "      Contents are regenerable (schema/synth; the portal bundle: scripts/portal-publish.mjs). To proceed:"
      echo "        aws s3 rb s3://${bucket} --force"
    fi
  fi
done
echo "  Done"
echo ""

# ──────────────────────────────────────────────────────────────────
# 2. Orphaned DynamoDB tables
# ──────────────────────────────────────────────────────────────────
echo "── Checking for orphaned DynamoDB tables ──"

DYNAMO_TABLES=(
  "${PREFIX}-scores"
  "${PREFIX}-sessions"
  "${PREFIX}-leaderboards"
)

for table in "${DYNAMO_TABLES[@]}"; do
  STATUS=$(aws dynamodb describe-table --table-name "$table" --query 'Table.TableStatus' --output text 2>/dev/null || echo "NOT_FOUND")
  if [[ "$STATUS" == "ACTIVE" ]]; then
    # Same ownership check as the buckets above — an empty table a live stack
    # owns is not an orphan.
    T_OWNER=$(aws cloudformation describe-stack-resources \
      --physical-resource-id "$table" \
      --query 'StackResources[0].StackName' --output text 2>/dev/null || echo "")
    if [[ -n "$T_OWNER" && "$T_OWNER" != "None" ]]; then
      echo "  Table ${table} is owned by stack '${T_OWNER}' — skipping"
    elif dynamo_empty "$table"; then
      echo "  Removing empty orphan table: ${table}"
      act aws dynamodb delete-table --table-name "$table" > /dev/null
    else
      echo "  ⚠️  Table ${table} has data — skipping deletion"
    fi
  elif [[ "$STATUS" == "DELETING" ]]; then
    echo "  Table ${table} is already deleting — waiting..."
    aws dynamodb wait table-not-exists --table-name "$table"
    echo "    Deleted"
  fi
done
echo "  Done"
echo ""

# ──────────────────────────────────────────────────────────────────
# 2b. Orphaned OrgIQ-Social tables (deploySocial=true)
#
# OrgIQ-Social creates ~27 tables under `${PREFIX}-social-` (or
# `${PREFIX}-social-<tableSuffix>-`) with RemovalPolicy.RETAIN AND deletion
# protection, like realtime-examples' ApplicationTables. A teardown leaves
# every one of them, and the next create fails on the first with "already
# exists". So: listed by prefix (a suffix namespace included), ownership
# asked of CloudFormation exactly as above, and an orphan that holds NOTHING
# has its deletion protection turned off — `delete-table` is refused while it
# is on — and is deleted. One that holds data (chat history, call log) is
# never deleted here: the message names both ways forward.
# ──────────────────────────────────────────────────────────────────
echo "── Checking for orphaned ${STACK_PREFIX}Social tables ──"

# Emptiness by asking for one item, not ItemCount: describe-table's count is
# refreshed about every six hours, so a table written to an hour ago reads 0.
dynamo_has_items() {
  local n
  n=$(aws dynamodb scan --table-name "$1" --limit 1 --select COUNT --query 'Count' --output text 2>/dev/null || echo "error")
  [[ "$n" != "0" ]]
}

SOCIAL_TABLES=$(aws dynamodb list-tables --region "$REGION" \
  --query "TableNames[?starts_with(@, '${PREFIX}-social-')]" --output text 2>/dev/null | tr '\t' '\n' || true)
SOCIAL_KEPT=()
for table in $SOCIAL_TABLES; do
  T_OWNER=$(aws cloudformation describe-stack-resources \
    --physical-resource-id "$table" \
    --query 'StackResources[0].StackName' --output text 2>/dev/null || echo "")
  if [[ -n "$T_OWNER" && "$T_OWNER" != "None" ]]; then
    continue  # a live ${STACK_PREFIX}Social owns it
  fi
  if dynamo_has_items "$table"; then
    SOCIAL_KEPT+=("$table")
  else
    echo "  Removing empty orphan table: ${table} (deletion protection off first)"
    act aws dynamodb update-table --table-name "$table" --no-deletion-protection-enabled > /dev/null
    act aws dynamodb delete-table --table-name "$table" > /dev/null
  fi
done
if [[ ${#SOCIAL_KEPT[@]} -gt 0 ]]; then
  echo "  ⚠️  ${#SOCIAL_KEPT[@]} orphaned social table(s) hold data — NOT deleted:"
  for t in "${SOCIAL_KEPT[@]}"; do echo "      ${t}"; done
  echo "      ${STACK_PREFIX}Social will FAIL to create these names while they exist. Either deploy into a"
  echo "      fresh namespace (--context tableSuffix=v2, passed to the middleware AND the social stack),"
  echo "      or, once the data is not wanted, per table:"
  echo "        aws dynamodb update-table --table-name <t> --no-deletion-protection-enabled"
  echo "        aws dynamodb delete-table --table-name <t>"
fi
echo "  Done"
echo ""

# ──────────────────────────────────────────────────────────────────
# 2c. Secrets scheduled for deletion
#
# A destroyed stack's secrets are SCHEDULED for deletion (a 7-30 day recovery
# window), and the name stays taken for that window: a rebuild inside it fails
# on the first fixed-name secret with "already scheduled for deletion". The
# stacks' secrets all have fixed names — the middleware's callback and
# realtime secrets, the CloudFront origin secret, the social and SFU secrets
# (`${PREFIX}-social-*`) — and all are generated. Same rule as destroy.sh's
# step 3 (which runs BEFORE its own cdk destroy, so the secrets that destroy
# deletes are still pending afterwards): a secret already scheduled for
# deletion is not recovered here, it is finished.
# ──────────────────────────────────────────────────────────────────
echo "── Clearing secrets scheduled for deletion ──"
PENDING_SECRETS=$(aws secretsmanager list-secrets --include-planned-deletion \
  --query "SecretList[?starts_with(Name, '${PREFIX}-') && DeletedDate != null].Name" \
  --output text 2>/dev/null || true)
if [[ -z "$PENDING_SECRETS" ]]; then
  echo "  None"
else
  for secret in $PENDING_SECRETS; do
    echo "  Force-deleting pending secret: ${secret}"
    act aws secretsmanager delete-secret --secret-id "$secret" --force-delete-without-recovery > /dev/null 2>&1 || true
  done
fi
echo "  Done"
echo ""

# ──────────────────────────────────────────────────────────────────
# 3. Orphaned ECR repositories
# (Should no longer be needed after emptyOnDelete:true, kept as safety net)
# ──────────────────────────────────────────────────────────────────
echo "── Checking for orphaned ECR repositories ──"

# Every repo the app owns, not just the six original agents. A repo missing
# from this list survives a teardown, and its stack then fails to create with
# "Resource of type 'AWS::ECR::Repository' ... already exists" — which is how
# OrgIQ-MiddlewareService blocked a rebuild here, three stacks from the end.
#
# Keep this in step with the repos AgentCoreRuntimeStack actually creates. The
# two assessment agents were absent for exactly the reason the comment above
# warns about — the list was written when there were six agents and did not
# grow when the fleet did, so an orphaned orgiq-assessment-* repo would have
# sailed past the sweep and failed OrgIQ-AgentCoreRuntime on create.
ECR_REPOS=(
  "${PREFIX}-supervisor"
  "${PREFIX}-search"
  "${PREFIX}-scoring"
  "${PREFIX}-advisor"
  "${PREFIX}-ingestion"
  "${PREFIX}-graph-builder"
  "${PREFIX}-assessment-scorer"
  "${PREFIX}-assessment-drafter"
  "${PREFIX}-agent-base"
  "${PREFIX}-devbox"
  "${PREFIX}-middleware"
  # OrgIQ-SocialImages (lib/social-images-stack.ts, SOCIAL_IMAGE_REPOS). RETAIN
  # like the middleware repo, so a teardown leaves the names taken and the next
  # create fails with "already exists" unless this sweep knows them.
  "${PREFIX}-social-gateway"
  "${PREFIX}-platform-api"
  "${PREFIX}-lvs-sfu"
)

for repo in "${ECR_REPOS[@]}"; do
  if aws ecr describe-repositories --repository-names "$repo" > /dev/null 2>&1; then
    # Ownership is decided by asking CloudFormation, NOT by reading a tag.
    #
    # CFN does not stamp aws:cloudformation:* tags onto AWS::ECR::Repository,
    # so the old tag check read "no owner" for every repo — orphan or not. It
    # was harmless only because of a second bug (an empty result prints the
    # literal "None", so the -z test never fired). Fixing that bug alone armed
    # a check whose premise was wrong, and one deploy force-deleted seven
    # repositories that OrgIQ-AgentCoreRuntime actively owns, taking their
    # images and leaving the stack pointing at nothing.
    #
    # describe-stack-resources --physical-resource-id answers the real
    # question: does any live stack manage this repo? Absence of an owner is
    # then a fact, not an inference from missing metadata.
    OWNER=$(aws cloudformation describe-stack-resources \
      --physical-resource-id "$repo" \
      --query 'StackResources[0].StackName' --output text 2>/dev/null || echo "")
    if [[ -z "$OWNER" || "$OWNER" == "None" ]]; then
      echo "  Removing orphan ECR repo (no stack manages it): ${repo}"
      act aws ecr delete-repository --repository-name "$repo" --force > /dev/null
    else
      echo "  Repo ${repo} is owned by stack '${OWNER}' — skipping"
    fi
  fi
done
echo "  Done"
echo ""

# ──────────────────────────────────────────────────────────────────
# 3b. Orphaned Cloud Map namespaces
# Cloud Map creates a namespace asynchronously, so CloudFormation can cancel
# one, record DELETE_COMPLETE, and have it finish creating afterwards. Its
# private zone then holds the name in the VPC and the next create fails
# ConflictingDomainExists. Delete only a namespace no stack owns and that has
# no services.
# ──────────────────────────────────────────────────────────────────
echo "── Checking for orphaned Cloud Map namespaces ──"
for ns in $(aws servicediscovery list-namespaces --region "$REGION" \
    --query "Namespaces[?Name=='${PREFIX}-documents.local' || Name=='${PREFIX}-social.local'].Id" \
    --output text 2>/dev/null || true); do
  if aws cloudformation describe-stack-resources --physical-resource-id "$ns" --region "$REGION" > /dev/null 2>&1; then
    continue
  fi
  services=$(aws servicediscovery list-services --region "$REGION" \
    --filters "Name=NAMESPACE_ID,Values=${ns},Condition=EQ" --query 'length(Services)' --output text 2>/dev/null || echo 1)
  if [[ "$services" == "0" ]]; then
    echo "  Deleting orphaned namespace ${ns}"
    act aws servicediscovery delete-namespace --id "$ns" --region "$REGION" > /dev/null 2>&1 || true
  else
    echo "  ⚠️  Namespace ${ns} is unowned but has services; left in place"
  fi
done
echo "  Done"
echo ""

# ──────────────────────────────────────────────────────────────────
# 4. CDK deploy
#
# --concurrency 5   deploy independent stacks in parallel (CDK respects
#                   addDependency() so the order is still correct)
# --no-rollback     on failure, stop instead of rolling back — much faster
#                   to iterate in dev (fix the error, redeploy)
# --method direct   skip changeset create→wait→execute round-trip on updates,
#                   saves ~15-30s per stack. Safe for dev; remove for prod.
# ──────────────────────────────────────────────────────────────────
# ──────────────────────────────────────────────────────────────────
# 3b. Sticky context — read the second-phase flags back from what is live.
#
# Several gates are CLI context, not cdk.json, because each needs an artifact
# that does not exist on a first deploy (an image, a stack output, a secret).
# Once they are live, every later deploy had to repeat them by hand, and one
# that forgot did real damage while reading as healthy: without
# deployMiddlewareService the BFF scales to 0; without deployPortal the
# CloudFront lock and origin rules go and the portal answers 403; without
# deployRuntimes every CfnRuntime is DELETED; and the runtimes' three callback
# secrets plus portalPublicUrl had to be copied out of Secrets Manager and
# CloudFormation into --context.
#
# So each value is read from the live account, ONLY when the caller did not
# pass it, and only once its artifact exists — a fresh account infers nothing,
# so first-deploy ordering is unchanged. DEPLOY_INFER_CONTEXT=false turns it off.
# ──────────────────────────────────────────────────────────────────
ctx_given() {
  local a
  for a in ${CDK_ARGS[@]+"${CDK_ARGS[@]}"}; do [[ "$a" == "$1="* ]] && return 0; done
  return 1
}
# live_read <var> <aws args...>: read live state into <var>. A resource that
# does not exist reads as "" (absent). ANY other failure (expired session,
# throttling, network) stops the deploy: treating an error as "not live" would
# deploy without the second-phase flags and delete live runtimes and services
# (DE-16). Exit 75 means "re-login and rerun"; nothing has been deployed yet.
live_read() {
  local __var=$1 __out __err __errfile
  shift
  __errfile=$(mktemp)
  if __out=$(aws "$@" 2>"$__errfile"); then
    rm -f "$__errfile"
    [[ "$__out" == "None" ]] && __out=""
    printf -v "$__var" '%s' "$__out"
    return 0
  fi
  __err=$(head -c 400 "$__errfile"); rm -f "$__errfile"
  if [[ "$__err" =~ (does\ not\ exist|[Nn]ot\ ?[Ff]ound|ResourceNotFound|ParameterNotFound|ClusterNotFound|ServiceNotFound) ]]; then
    printf -v "$__var" '%s' ""
    return 0
  fi
  echo "✖ could not read live state (aws $1 $2): ${__err}" >&2
  echo "  Refusing to infer second-phase context from a failed read: deploying without it would remove live runtimes and services." >&2
  echo "  Re-login (aws sts get-caller-identity) and rerun, or pass DEPLOY_INFER_CONTEXT=false with every context yourself." >&2
  exit 75
}
stack_output() {  # stack_output <var> <stack> <output-key>
  live_read "$1" cloudformation describe-stacks --stack-name "$2" --region "$REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='$3'].OutputValue" --output text
}
INFERRED=()
INFERRED_SHOWN=()
infer() {  # infer <key> <value> [secret]
  ctx_given "$1" && return 0
  INFERRED+=(--context "$1=$2")
  if [[ "${3:-}" == "secret" ]]; then INFERRED_SHOWN+=("$1=<from Secrets Manager>"); else INFERRED_SHOWN+=("$1=$2"); fi
}
if [[ "${DEPLOY_INFER_CONTEXT:-true}" == "true" ]]; then
  echo "── Inferring second-phase context from the live account ──"
  live_read RUNTIME_COUNT cloudformation list-stack-resources --stack-name ${STACK_PREFIX}AgentCoreRuntime --region "$REGION" \
    --query "length(StackResourceSummaries[?ResourceType=='AWS::BedrockAgentCore::Runtime'])" --output text
  [[ "$RUNTIME_COUNT" =~ ^[1-9] ]] && infer deployRuntimes true
  # Which runtimes are live, so an onlyAgents that would delete one is refused
  # at synth (agentcore-runtime-stack.ts, DE-1).
  if [[ "$RUNTIME_COUNT" =~ ^[1-9] ]]; then
    live_read LIVE_RUNTIMES cloudformation list-stack-resources --stack-name ${STACK_PREFIX}AgentCoreRuntime --region "$REGION" \
      --query "StackResourceSummaries[?ResourceType=='AWS::BedrockAgentCore::Runtime'].LogicalResourceId" --output text
    [[ -n "$LIVE_RUNTIMES" ]] && infer liveRuntimeIds "$(echo "$LIVE_RUNTIMES" | tr -s '[:space:]' ',' | sed 's/,$//')"
  fi

  live_read MW_DESIRED ecs describe-services --cluster "${PREFIX}-middleware" --services "${PREFIX}-middleware" --region "$REGION" \
    --query 'services[0].desiredCount' --output text
  [[ "$MW_DESIRED" =~ ^[1-9] ]] && infer deployMiddlewareService true
  stack_output MW_CIDRS ${STACK_PREFIX}MiddlewareService MiddlewareAllowedCidrs
  [[ "$MW_CIDRS" =~ ^[0-9] ]] && infer albAllowCidr "$MW_CIDRS"

  stack_output PORTAL_URL ${STACK_PREFIX}Portal PortalUrl
  if [[ -n "$PORTAL_URL" ]]; then
    infer deployPortal true
    infer portalPublicUrl "$PORTAL_URL"
    # Only once OrgIQ-Portal has written the parameters the middleware resolves.
    live_read PORTAL_URL_PARAM ssm get-parameter --name "/${PREFIX}/portal/url" --region "$REGION" \
      --query 'Parameter.Value' --output text
    [[ -n "$PORTAL_URL_PARAM" ]] && infer portalPublicUrls true
    # The social distributions' URLs, each only once OrgIQ-Portal wrote it: the
    # middleware and OrgIQ-Social resolve them by name at deploy time, and a
    # read before the parameter exists fails the whole stack ("Unable to fetch
    # parameters ... from parameter store", the fresh-account cycle).
    live_read PORTAL_PLATFORM_PARAM ssm get-parameter --name "/${PREFIX}/portal/platform-api-url" --region "$REGION" \
      --query 'Parameter.Value' --output text
    [[ -n "$PORTAL_PLATFORM_PARAM" ]] && infer portalPlatformApiUrlLive true
    live_read PORTAL_VIDEO_PARAM ssm get-parameter --name "/${PREFIX}/portal/video-url" --region "$REGION" \
      --query 'Parameter.Value' --output text
    [[ -n "$PORTAL_VIDEO_PARAM" ]] && infer portalVideoUrlLive true
    # The SFU's CORS origin is the portal, known as soon as the portal is: a
    # first OrgIQ-SocialMedia create (nothing social live yet) needs it too.
    infer socialPortalOrigin "$PORTAL_URL"
  fi

  # The middleware as its own realtime gateway, read off the running task.
  live_read MW_TASKDEF ecs describe-services --cluster "${PREFIX}-middleware" --services "${PREFIX}-middleware" --region "$REGION" \
    --query 'services[0].taskDefinition' --output text
  if [[ "$MW_TASKDEF" == arn:* ]]; then
    live_read RT_GW ecs describe-task-definition --task-definition "$MW_TASKDEF" --region "$REGION" \
      --query "taskDefinition.containerDefinitions[0].environment[?name=='REALTIME_GATEWAY'].value | [0]" --output text
    [[ "$RT_GW" == "on" ]] && infer realtimeGateway true
    # The opt-in features the task carries, so a deploy that does not name them keeps them (the interviews
    # flag also holds OrgIQ-Foundation's résumé bucket, whose exports the middleware imports).
    taskdef_env() {  # taskdef_env <var> <ENV_NAME>
      live_read "$1" ecs describe-task-definition --task-definition "$MW_TASKDEF" --region "$REGION" \
        --query "taskDefinition.containerDefinitions[0].environment[?name=='$2'].value | [0]" --output text
    }
    taskdef_env MW_VOICE VOICE_LIVE_MODEL
    [[ -n "$MW_VOICE" && "$MW_VOICE" != "None" ]] && infer voice true
    taskdef_env MW_INTERVIEWS INTERVIEWS_ENABLED
    if [[ "$MW_INTERVIEWS" == "true" ]]; then
      infer interviews true
      taskdef_env MW_IV_GUEST INTERVIEWS_GUEST_REALTIME
      [[ "$MW_IV_GUEST" == "true" || "$MW_IV_GUEST" == "false" ]] && infer interviewsGuestRealtime "$MW_IV_GUEST"
      # Any optional INTERVIEWS_* setting it was given (-c interviewsSettings), as the same JSON.
      live_read MW_IV_ENV ecs describe-task-definition --task-definition "$MW_TASKDEF" --region "$REGION" \
        --query "taskDefinition.containerDefinitions[0].environment[?starts_with(name, 'INTERVIEWS_')]" --output json
      MW_IV_SETTINGS=$(printf '%s' "${MW_IV_ENV:-[]}" | python3 -c '
import json, sys
owned = {"INTERVIEWS_ENABLED", "INTERVIEWS_RESUME_BUCKET", "INTERVIEWS_GUEST_REALTIME"}
rows = [r for r in json.load(sys.stdin) or [] if r["name"] not in owned]
print(json.dumps({r["name"]: r["value"] for r in rows}, separators=(",", ":")) if rows else "")')
      [[ -n "$MW_IV_SETTINGS" ]] && infer interviewsSettings "$MW_IV_SETTINGS"
    fi
    taskdef_env MW_MILO MEETING_ASSISTANT_ENABLED
    [[ "$MW_MILO" == "true" ]] && infer meetingAssistant true
  fi

  # The opt-in Social stacks. Each consumes the middleware's exports, so a
  # deploy without its flag would try to delete exports still in use.
  stack_live() {
    local st
    live_read st cloudformation describe-stacks --stack-name "$1" --region "$REGION" --query 'Stacks[0].StackStatus' --output text
    case "$st" in ""|DELETE_*) return 1 ;; *) return 0 ;; esac
  }
  stack_live ${STACK_PREFIX}SocialImages && infer deploySocialImages true
  if stack_live ${STACK_PREFIX}SocialMedia; then
    infer deploySocialMedia true
    stack_output SFU_DIGEST ${STACK_PREFIX}SocialMedia SfuImageDigest
    [[ "$SFU_DIGEST" == sha256:* ]] && infer sfuImageDigest "$SFU_DIGEST"
    # The host image: AWS's newest would replace the SFU on every deploy after
    # an Amazon Linux release (hostImage in lib/social-media-stack.ts).
    stack_output SFU_AMI ${STACK_PREFIX}SocialMedia SfuAmiId
    [[ "$SFU_AMI" == ami-* ]] && infer sfuAmiId "$SFU_AMI"
    stack_output SFU_CIDRS ${STACK_PREFIX}SocialMedia SfuAllowedCidrs
    [[ "$SFU_CIDRS" =~ ^[0-9] ]] && infer sfuAllowCidr "$SFU_CIDRS"
    # The middleware resolves the SFU's address and admin token from these parameters (Milo's audio taps).
    live_read SFU_IP_PARAM ssm get-parameter --name "/${PREFIX}/social/sfu-private-ip" --region "$REGION" \
      --query 'Parameter.Value' --output text
    [[ "$SFU_IP_PARAM" =~ ^[0-9] ]] && infer sfuLive true
  fi
  # The microVM runner's two stacks (-c microvm=true); the middleware imports the runtime's exports.
  stack_live ${STACK_PREFIX}MicrovmRuntime && infer microvm true
  # TURN (opt-in on OrgIQ-SocialMedia): its relay and allowlist must be
  # re-supplied or the next deploy deletes the relay (DE-23).
  if stack_live ${STACK_PREFIX}SocialMedia; then
    stack_output TURN_IP ${STACK_PREFIX}SocialMedia TurnPublicIp
    if [[ -n "$TURN_IP" ]]; then
      infer deployTurn true
      stack_output TURN_AMI ${STACK_PREFIX}SocialMedia TurnAmiId
      [[ "$TURN_AMI" == ami-* ]] && infer turnAmiId "$TURN_AMI"
      stack_output TURN_CIDRS ${STACK_PREFIX}SocialMedia TurnAllowedCidrs
      [[ "$TURN_CIDRS" =~ ^[0-9:] ]] && infer turnAllowCidr "$TURN_CIDRS"
    fi
  fi

  # The devbox runtime (OrgIQ-Devbox phase 2). Without deployDevbox a plain
  # deploy deletes the runtime and wipes every workspace (DE-52); its org
  # access and lab wiring are carried the same way (DE-51).
  if stack_live ${STACK_PREFIX}Devbox; then
    stack_output DEVBOX_ARN ${STACK_PREFIX}Devbox DevboxRuntimeArn
    if [[ "$DEVBOX_ARN" == arn:* ]]; then
      infer deployDevbox true
      stack_output DEVBOX_ORG ${STACK_PREFIX}Devbox DevboxOrgAccess
      [[ "$DEVBOX_ORG" == "true" ]] && infer devboxOrgAccess true
      stack_output DEVBOX_LAB ${STACK_PREFIX}Devbox DevboxLabApiBase
      if [[ "$DEVBOX_LAB" == http* ]]; then
        infer labApiBase "$DEVBOX_LAB"
        # The lab secret now reaches the runtime by name (LAB_CALLBACK_SECRET_ID,
        # lib/callback-secrets.ts). Its VALUE is only copied into context for
        # images that cannot fetch it yet: PLAINTEXT_CALLBACK_SECRETS=1, one
        # release (infra/SECURITY-NOTES.md).
        # (plaintextCallbackSecrets itself is inferred with the runtime secrets below.)
        if [[ "${PLAINTEXT_CALLBACK_SECRETS:-}" == 1 ]] && ! ctx_given labCallbackSecret; then
          live_read LAB_SECRET secretsmanager get-secret-value --secret-id "${PREFIX}-lab-callback-secret" --region "$REGION" \
            --query SecretString --output text
          [[ -n "$LAB_SECRET" ]] && infer labCallbackSecret "$LAB_SECRET" secret
        fi
      fi
    fi
  fi

  if stack_live ${STACK_PREFIX}Social; then
    infer deploySocial true
    # OrgIQ-Social's Redis parameter: the middleware reads it (REDIS_URL, and
    # the autoscale default) only with socialLive, so never before it exists.
    live_read SOCIAL_REDIS_PARAM ssm get-parameter --name "/${PREFIX}/social/redis-url" --region "$REGION" \
      --query 'Parameter.Value' --output text
    [[ -n "$SOCIAL_REDIS_PARAM" ]] && infer socialLive true
    stack_output PLATFORM_DIGEST ${STACK_PREFIX}Social PlatformApiImageDigest
    stack_output PLATFORM_SVC ${STACK_PREFIX}Social PlatformApiServiceName
    PLATFORM_DESIRED=0
    if [[ -n "$PLATFORM_SVC" ]]; then
      live_read PLATFORM_DESIRED ecs describe-services --cluster "${PREFIX}-middleware" \
        --services "$PLATFORM_SVC" --region "$REGION" --query 'services[0].desiredCount' --output text
    fi
    if [[ "$PLATFORM_DIGEST" == sha256:* && "$PLATFORM_DESIRED" =~ ^[1-9] ]]; then
      infer deploySocialService true
      infer platformApiImageDigest "$PLATFORM_DIGEST"
    fi
  fi

  # The document workspace: live when the middleware stack reports its public
  # socket URL. Its context (image digests, key-secret ARNs) is the SSM copy
  # scripts/docker/document-workspace-push.mjs writes; a deploy without it
  # would tear the document services down.
  stack_output DOC_GATEWAY_URL ${STACK_PREFIX}MiddlewareService DocumentGatewayPublicUrl
  if [[ -n "$DOC_GATEWAY_URL" ]]; then
    live_read DOC_CONFIG ssm get-parameter --name "/${PREFIX}/documents/workspace-config" --region "$REGION" \
      --query 'Parameter.Value' --output text
    if [[ "$DOC_CONFIG" == "{"* ]]; then
      infer deployDocumentWorkspace true
      infer documentWorkspace "$DOC_CONFIG"
    fi
  fi

  # The runtimes' machine-callback secrets (lib/agentcore-runtime-stack.ts):
  # minted by OrgIQ-MiddlewareService. The runtimes read them by name now
  # (`*_SECRET_ID`); the values are copied into context only for images that
  # cannot fetch them yet: PLAINTEXT_CALLBACK_SECRETS=1, one release.
  [[ "${PLAINTEXT_CALLBACK_SECRETS:-}" == 1 ]] && infer plaintextCallbackSecrets true
  for pair in approvalsRequestSecret:approvals-request harnessTraceSecret:harness-trace \
              assessmentRunCompleteSecret:assessment-run-complete; do
    [[ "${PLAINTEXT_CALLBACK_SECRETS:-}" == 1 ]] || continue
    key=${pair%%:*}
    ctx_given "$key" && continue
    live_read val secretsmanager get-secret-value --secret-id "${PREFIX}-${pair#*:}-secret" --region "$REGION" \
      --query SecretString --output text
    [[ -n "$val" && "$val" != "None" ]] && infer "$key" "$val" secret
  done

  if [[ ${#INFERRED_SHOWN[@]} -eq 0 ]]; then
    echo "  None (nothing second-phase is live yet)"
  else
    for s in "${INFERRED_SHOWN[@]}"; do echo "  --context ${s}"; done
  fi
  echo ""
fi

echo "── Running cdk deploy ──"
echo ""

# --method direct only works for updates, not initial stack creation.
# Detect whether any stacks are being created fresh and fall back to
# change-set method if so (change-set works for both create and update).
EXISTING_STACKS=$(aws cloudformation list-stacks \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE UPDATE_ROLLBACK_COMPLETE \
  --query "StackSummaries[?starts_with(StackName, \`${STACK_PREFIX}\`)].StackName" \
  --output text 2>/dev/null || echo "")

STACKS_TO_DEPLOY=$("${CDK[@]}" ls "${ENV_CONTEXT[@]}" ${INFERRED[@]+"${INFERRED[@]}"} 2>/dev/null | grep "^${STACK_PREFIX}" || echo "")
ALL_EXIST=true
while IFS= read -r stack; do
  [[ -z "$stack" ]] && continue
  if ! echo "$EXISTING_STACKS" | grep -qw "$stack"; then
    ALL_EXIST=false
    break
  fi
done <<< "$STACKS_TO_DEPLOY"

if $ALL_EXIST; then
  METHOD="direct"
else
  METHOD="change-set"
fi

# What this invocation will actually deploy. `cdk deploy <stack>` also deploys
# every stack the named one depends on (unless -e/--exclusively), and those
# fail exactly as the named one can. Scoping the diff, the replacement recovery
# and the reconciliation to the named stack alone let a dependency's refused
# replacement through all three: `./deploy.sh OrgIQ-SocialMedia` redeployed
# OrgIQ-MiddlewareService under --no-rollback, it went UPDATE_FAILED, the
# SocialMedia change never ran, and the script still printed "all 1 expected
# stack(s) healthy". So named stacks expand to their dependency closure here.
NAMED_STACKS=()
OTHER_ARGS=()
EXCLUSIVE=false
for arg in ${CDK_ARGS[@]+"${CDK_ARGS[@]}"}; do
  case "$arg" in
    "${STACK_PREFIX}"*) NAMED_STACKS+=("$arg") ;;
    -e|--exclusively) EXCLUSIVE=true; OTHER_ARGS+=("$arg") ;;
    *) OTHER_ARGS+=("$arg") ;;
  esac
done
# Readers BY NAME: stacks that resolve another stack's SSM parameters at
# deploy time, so CloudFormation sees no dependency. OrgIQ-Social bakes the SFU
# host's private IP (platform-api's VIDEO_API_URL) and instance id (the video
# origin's ALB target) from OrgIQ-SocialMedia, and the SFU instance is replaced
# on every image roll or user-data change. Deploying SocialMedia alone left
# both pointing at a terminated instance (platform-api's SFU calls timed out,
# every POST /api/video/sessions 504). A named producer brings its readers.
READS_BY_NAME=("${STACK_PREFIX}SocialMedia:${STACK_PREFIX}Social")
if [[ ${#NAMED_STACKS[@]} -gt 0 ]] && ! $EXCLUSIVE; then
  for pair in "${READS_BY_NAME[@]}"; do
    producer="${pair%%:*}" reader="${pair#*:}"
    printf '%s\n' "${NAMED_STACKS[@]}" | grep -qx "$producer" || continue
    printf '%s\n' "${NAMED_STACKS[@]}" | grep -qx "$reader" && continue
    echo "$STACKS_TO_DEPLOY" | grep -qx "$reader" || continue
    echo "  ${reader} reads ${producer}'s parameters by name: deploying it too."
    NAMED_STACKS+=("$reader")
  done
fi
SELECTED_STACKS=()
if [[ ${#NAMED_STACKS[@]} -gt 0 ]]; then
  if $EXCLUSIVE; then
    SELECTED_STACKS=("${NAMED_STACKS[@]}")
  else
    while IFS= read -r stack; do
      [[ -n "$stack" ]] && SELECTED_STACKS+=("$stack")
    done < <("${CDK[@]}" ls "${NAMED_STACKS[@]}" --show-dependencies --json "${ENV_CONTEXT[@]}" ${OTHER_ARGS[@]+"${OTHER_ARGS[@]}"} ${INFERRED[@]+"${INFERRED[@]}"} 2>/dev/null \
      | node -e 'for (const s of JSON.parse(require("fs").readFileSync(0, "utf8"))) console.log(s.id)' 2>/dev/null || true)
    # No closure means cdk could not synthesize (2026-10-30: node lost a
    # library mid-run and every cdk call aborted). Deploying the names alone
    # would skip their dependencies and readers, so stop here instead.
    if [[ ${#SELECTED_STACKS[@]} -eq 0 ]]; then
      echo "  ✗ Could not list ${NAMED_STACKS[*]} with their dependencies (cdk ls failed); not deploying." >&2
      echo "    Run: ${CDK[*]} ls ${NAMED_STACKS[*]} --show-dependencies" >&2
      exit 1
    fi
    if [[ ${#SELECTED_STACKS[@]} -gt ${#NAMED_STACKS[@]} ]]; then
      echo "  ${NAMED_STACKS[*]} deploys with its dependencies: ${SELECTED_STACKS[*]}"
      echo "  (-e / --exclusively deploys only the named stacks)"
      echo ""
    fi
  fi
fi

# --no-rollback cannot replace a resource (see the recovery below), and that
# recovery rolls back before retrying — which strands every RETAINed resource
# the refused attempt had already created (the document workspace's tables and
# upload EFS), so the retry then fails "already exists". When the diff shows a
# replacement, deploy with rollback from the start instead.
NO_ROLLBACK=true
PLAN_DIFF="${SCRIPT_DIR}/../cdk.out/deploy-plan.diff"
if [[ "$METHOD" == "direct" ]] || $PLAN_ONLY; then
  # The same stacks the deploy will touch: `cdk diff <stack>` alone skips its dependencies.
  if [[ ${#SELECTED_STACKS[@]} -gt 0 ]]; then
    DIFF_ARGS=("${SELECTED_STACKS[@]}" ${OTHER_ARGS[@]+"${OTHER_ARGS[@]}"})
  elif [[ ${#CDK_ARGS[@]} -eq 0 ]]; then DIFF_ARGS=(); else DIFF_ARGS=("${CDK_ARGS[@]}"); fi
  mkdir -p "$(dirname "$PLAN_DIFF")"
  "${CDK[@]}" diff "${ENV_CONTEXT[@]}" ${DIFF_ARGS[@]+"${DIFF_ARGS[@]}"} ${INFERRED[@]+"${INFERRED[@]}"} > "$PLAN_DIFF" 2>&1 || true
  if grep -qE '\(requires replacement\)|\(may cause replacement\)|[[:space:]]replace$' "$PLAN_DIFF"; then
    NO_ROLLBACK=false
  fi
fi

if $PLAN_ONLY; then
  echo "── Plan ──"
  if [[ ${#SELECTED_STACKS[@]} -gt 0 ]]; then echo "  stacks: ${SELECTED_STACKS[*]}"; else echo "  stacks: all (${STACKS_TO_DEPLOY//$'\n'/ })"; fi
  echo "  method=${METHOD}  no-rollback=${NO_ROLLBACK}"
  echo "  changes (full diff: ${PLAN_DIFF}):"
  awk '/^Stack /{stack=$2} /\[[~+-]\] /{n[stack]++} /requires replacement|may cause replacement|[[:space:]]replace$/{r[stack]++} END{for (k in n) printf "    %-34s %3d change(s)%s\n", k, n[k], (r[k] ? ", " r[k] " REPLACEMENT(S)" : "")}' "$PLAN_DIFF" | sort
  { grep -E 'requires replacement|may cause replacement' "$PLAN_DIFF" || true; } | sed 's/^/      /' | head -20
  grep -qE '\[[~+-]\] ' "$PLAN_DIFF" || echo "    none"
  echo ""
  echo "  a real run then applies the schema migrations and the service logins (DEPLOY_ROLES_DRY_RUN=true infra/scripts/deploy-roles.sh shows that step)"
  echo "✓ Plan only — nothing deployed, migrated or deleted."
  exit 0
fi

CDK_FLAGS=(
  --require-approval never
  --concurrency 5
  --method "$METHOD"
)
$NO_ROLLBACK && CDK_FLAGS+=(--no-rollback)

echo "  method=${METHOD}  concurrency=5  no-rollback=${NO_ROLLBACK}"
echo ""

# ──────────────────────────────────────────────────────────────────
# Honest exit status — do NOT trust `cdk deploy` to fail loudly.
#
# A `cdk deploy --all` that dies mid-fleet does NOT reliably exit non-zero. When
# OrgIQ-KnowledgeBase hit CREATE_FAILED (a fresh-cluster Data-API race in its
# DbInitExtension custom resource), the SIX stacks that import its exports —
# Agents, AgentCoreGateway, AgentCoreRuntime, AgentCoreTelemetry, Observability,
# MiddlewareService — were silently skipped and the script STILL exited 0. `set
# -e` never fired; we only learned the deploy was half-built by reading the log
# and querying stacks by hand.
#
# So the cdk exit code is not the last word. After deploying we reconcile the
# set of stacks this invocation was meant to produce against their ACTUAL
# CloudFormation status and exit non-zero if any is not in a healthy *_COMPLETE
# state — the same FAILURES[]-array honesty destroy.sh uses.
# ──────────────────────────────────────────────────────────────────

run_cdk_deploy() {
  if [[ ${#CDK_ARGS[@]} -eq 0 ]]; then
    "${CDK[@]}" deploy --all "${ENV_CONTEXT[@]}" ${INFERRED[@]+"${INFERRED[@]}"} "${CDK_FLAGS[@]}"
  elif [[ ${#NAMED_STACKS[@]} -gt 0 ]]; then
    # The names given plus the readers-by-name added above.
    "${CDK[@]}" deploy "${NAMED_STACKS[@]}" ${OTHER_ARGS[@]+"${OTHER_ARGS[@]}"} "${ENV_CONTEXT[@]}" ${INFERRED[@]+"${INFERRED[@]}"} "${CDK_FLAGS[@]}"
  else
    "${CDK[@]}" deploy "${CDK_ARGS[@]}" "${ENV_CONTEXT[@]}" ${INFERRED[@]+"${INFERRED[@]}"} "${CDK_FLAGS[@]}"
  fi
}

# The stacks this invocation is expected to produce. Explicit OrgIQ-* names on
# the command line scope the deploy to those and the dependencies cdk deploys
# with them (SELECTED_STACKS above; exactly the names with -e); otherwise (`--all`, or context-only args like `--context k=v`) the
# whole app is deployed and STACKS_TO_DEPLOY (from `cdk ls` above) is the
# expected set. This keeps the single-stack invocation — e.g. `./deploy.sh
# OrgIQ-AgentCoreRuntime --context deployRuntimes=true` — reconciling only
# against OrgIQ-AgentCoreRuntime, not the whole fleet.
EXPECTED_STACKS=()
if [[ ${#SELECTED_STACKS[@]} -gt 0 ]]; then
  EXPECTED_STACKS=("${SELECTED_STACKS[@]}")
fi
if [[ ${#EXPECTED_STACKS[@]} -eq 0 ]]; then
  while IFS= read -r stack; do
    [[ -n "$stack" ]] && EXPECTED_STACKS+=("$stack")
  done <<< "$STACKS_TO_DEPLOY"
fi
if [[ ${#EXPECTED_STACKS[@]} -eq 0 ]]; then
  echo "  ✗ Could not determine which stacks to deploy (cdk ls returned nothing)."
  echo "    Refusing to report success over an unknown deploy set."
  exit 1
fi

kb_expected() {
  local s
  for s in "${EXPECTED_STACKS[@]}"; do
    [[ "$s" == "${STACK_PREFIX}KnowledgeBase" ]] && return 0
  done
  return 1
}

# The one KB failure worth auto-retrying: on a freshly-created Aurora cluster the
# Data API (HttpEndpoint) is not yet reachable when the KB's DbInitExtension
# custom resource runs, so it fails with "HttpEndpoint is not enabled" and the
# stack lands in CREATE_FAILED. It is a startup race — by a second attempt the
# Data API endpoint is stable. A sibling change hardens the CDK side; this is
# defense in depth so deploy.sh recovers even if the race slips through.
kb_hit_datapi_race() {
  [[ "$(stack_status ${STACK_PREFIX}KnowledgeBase)" == "CREATE_FAILED" ]] || return 1
  local reason
  reason=$(aws cloudformation describe-stack-events \
    --stack-name ${STACK_PREFIX}KnowledgeBase --region "$REGION" \
    --query "StackEvents[?ResourceStatus=='CREATE_FAILED'].ResourceStatusReason" \
    --output text 2>/dev/null || echo "")
  echo "$reason" | grep -qiE 'HttpEndpoint is not enabled|DbInit'
}

# ──────────────────────────────────────────────────────────────────
# Schema migrations (DE-20)
#
# The new BFF must start on the new schema, so when OrgIQ-Aurora is already
# live the migration ledger applies every repeatable/versioned entry of
# schema/manifest.json BEFORE cdk deploy. `data` entries never run here: one
# marked `before: middleware` that is not applied stops a deploy that
# includes OrgIQ-MiddlewareService and prints its plan/approve/apply commands
# (the page-thread migration is the first). On a fresh account Aurora does
# not exist yet, so the step runs after cdk deploy creates it.
# DEPLOY_MIGRATE=false skips both.
# ──────────────────────────────────────────────────────────────────
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
if [[ -x "${REPO_ROOT}/.venv-synth/bin/python" ]]; then MIGRATE_PY="${REPO_ROOT}/.venv-synth/bin/python"; else MIGRATE_PY=python3; fi
run_migrate() {
  (cd "$REPO_ROOT" && AWS_REGION="$REGION" ENV_STACK_PREFIX="$ENV_STACK_PREFIX" "$MIGRATE_PY" -m schema.migrate "$@")
}
aurora_live() {
  case "$(stack_status ${STACK_PREFIX}Aurora)" in
    CREATE_COMPLETE|UPDATE_COMPLETE|IMPORT_COMPLETE|UPDATE_ROLLBACK_COMPLETE) return 0 ;;
    *) return 1 ;;
  esac
}
# ── Service logins (P-22) ──
# infra/scripts/deploy-roles.sh: `schema/apply_all_seed.py --roles-only` as the
# master secret: service_roles.sql, graph_readonly_role.sql and
# row_level_security.sql, each login's password from the secret OrgIQ-Aurora
# minted for it, then the engine's own check of every boundary. Idempotent.
# It must follow every migration (there are no default privileges, so a new
# table is invisible to the middleware until it runs) and precede the
# middleware, which logs in as orgiq_app_middleware: without it a deploy
# "completes" with a BFF that cannot reach its database.
# DEPLOY_ROLES=false skips it; DEPLOY_ROLES_DRY_RUN=true prints what it would do.
run_roles() {
  if [[ "${DEPLOY_ROLES:-true}" != "true" ]]; then
    echo "── Service logins skipped (DEPLOY_ROLES=false) ──"
    return 0
  fi
  REGION="$REGION" ENV_STACK_PREFIX="$ENV_STACK_PREFIX" MIGRATE_PY="$MIGRATE_PY" bash "${SCRIPT_DIR}/deploy-roles.sh"
}
MIGRATE_AFTER_DEPLOY=false
if [[ "${DEPLOY_MIGRATE:-true}" == "true" ]]; then
  echo "── Schema migrations (python -m schema.migrate) ──"
  if aurora_live; then
    if ! run_migrate apply --schema-only; then
      echo "  ✗ Schema migration failed; not deploying a BFF onto a half-migrated schema." >&2
      echo "    Fix it and rerun, or DEPLOY_MIGRATE=false to skip on purpose." >&2
      exit 1
    fi
    if printf '%s\n' "${EXPECTED_STACKS[@]}" | grep -qx "${STACK_PREFIX}MiddlewareService"; then
      if ! run_migrate gate --before middleware; then
        echo "  ✗ A data migration must be approved and applied before the middleware deploys (commands above)." >&2
        exit 1
      fi
    fi
    if ! run_roles; then
      echo "  ✗ The service logins failed; not deploying a BFF that cannot log in to its database." >&2
      echo "    Fix it and rerun, or DEPLOY_ROLES=false to skip on purpose." >&2
      exit 1
    fi
  else
    MIGRATE_AFTER_DEPLOY=true
    echo "  ${STACK_PREFIX}Aurora is not live yet; migrations run after cdk deploy creates it."
  fi
  echo ""
else
  echo "── Schema migrations skipped (DEPLOY_MIGRATE=false) ──"
  echo ""
fi

# Deploy. `|| DEPLOY_RC=$?` keeps `set -e` from aborting on a mid-fleet failure,
# so we always reach the reconciliation below no matter how cdk exits.
DEPLOY_RC=0
run_cdk_deploy || DEPLOY_RC=$?

# ── Targeted single-shot recovery for the KB Data-API race ──
# A CREATE_FAILED stack cannot be updated — CFN accepts only a delete then a
# fresh create — so delete the failed KB stack and re-run the deploy ONCE. The
# retry is bounded to a single shot (KB_RETRIED) so a genuinely-broken deploy
# cannot loop. Gated on the KB being in scope for this invocation, so a
# single-stack run never deletes a KB it was not asked to touch. This mirrors
# exactly the manual recovery that worked this session: delete failed KB stack →
# redeploy → KB + all six downstream came up clean. (Safe on a first deploy: the
# downstream importers were skipped, so nothing consumes the KB's exports yet.)
if [[ "${KB_RETRIED:-false}" == "false" ]] && kb_expected && kb_hit_datapi_race; then
  echo ""
  echo "── ${STACK_PREFIX}KnowledgeBase CREATE_FAILED on the Data-API race — recovering ──"
  echo "  Deleting the failed KB stack (a CREATE_FAILED stack cannot be updated)..."
  aws cloudformation delete-stack --stack-name ${STACK_PREFIX}KnowledgeBase --region "$REGION" 2>/dev/null || true
  aws cloudformation wait stack-delete-complete --stack-name ${STACK_PREFIX}KnowledgeBase --region "$REGION" 2>/dev/null || true
  echo "  Re-running the deploy once (Data API endpoint is stable by now)..."
  KB_RETRIED=true
  DEPLOY_RC=0
  run_cdk_deploy || DEPLOY_RC=$?
fi

# ── Targeted single-shot recovery for a replacement blocked by --no-rollback ──
#
# `--no-rollback` above is a real win when iterating, and it has one hard edge:
# CloudFormation REFUSES outright any update that would REPLACE a resource while
# rollback is disabled — "Replacement type updates not supported on stack with
# disable-rollback" — and the stack lands in UPDATE_FAILED having changed
# nothing. An ECS TaskDefinition is replaced on every change, so this made
# OrgIQ-MiddlewareService's task definition permanently un-updatable *through
# this script*: every image push, env var and IAM change failed identically, and
# the recovery had to be run by hand each time.
#
# Two things made it worse than a plain failure. The stack is left in a
# NON-terminal state, so the obvious next move — re-run the deploy — fails with
# a completely different error ("please use the disable-rollback parameter")
# that reads like a new problem. And `cdk deploy` exits 0 through both, so
# without the reconciliation below the script would have called it a success.
#
# So: detect exactly that reason, roll the affected stacks back to a terminal
# state, and re-run the deploy ONCE with rollback enabled — which permits
# replacements. Bounded to a single shot (REPLACE_RETRIED) so a genuinely broken
# deploy cannot loop, and scoped to EXPECTED_STACKS so it never rolls back a
# stack this invocation was not asked to touch.
replacement_blocked() {
  local stack="$1" reason
  [[ "$(stack_status "$stack")" == "UPDATE_FAILED" ]] || return 1
  reason=$(aws cloudformation describe-stack-events \
    --stack-name "$stack" --region "$REGION" \
    --query "StackEvents[?ResourceStatus=='UPDATE_FAILED'].ResourceStatusReason" \
    --output text 2>/dev/null || echo "")
  echo "$reason" | grep -qi 'Replacement type updates not supported'
}

# Back to a terminal state. `rollback-stack` is the documented way out of a
# non-terminal UPDATE_FAILED; there is no waiter for it — `stack-update-complete`
# treats UPDATE_ROLLBACK_COMPLETE as a failure — so poll for any status that is
# not still in progress.
await_terminal() {
  local stack="$1" i st
  for i in $(seq 1 60); do
    st=$(stack_status "$stack")
    case "$st" in *_IN_PROGRESS) sleep 10 ;; *) echo "$st"; return 0 ;; esac
  done
  stack_status "$stack"
}

BLOCKED=()
if [[ "${REPLACE_RETRIED:-false}" == "false" ]]; then
  for stack in "${EXPECTED_STACKS[@]}"; do
    replacement_blocked "$stack" && BLOCKED+=("$stack")
  done
fi
if [[ ${#BLOCKED[@]} -gt 0 ]]; then
  echo ""
  echo "── ${#BLOCKED[@]} stack(s) need a resource REPLACEMENT, which --no-rollback forbids ──"
  for stack in "${BLOCKED[@]}"; do
    echo "  ${stack}: rolling back to a terminal state..."
    aws cloudformation rollback-stack --stack-name "$stack" --region "$REGION" >/dev/null 2>&1 || true
    echo "  ${stack}: now $(await_terminal "$stack")"
  done
  echo "  Re-running the deploy once WITH rollback enabled (replacements allowed)..."
  KEEP_FLAGS=()
  for f in "${CDK_FLAGS[@]}"; do
    [[ "$f" == "--no-rollback" ]] || KEEP_FLAGS+=("$f")
  done
  CDK_FLAGS=("${KEEP_FLAGS[@]}")
  REPLACE_RETRIED=true
  DEPLOY_RC=0
  run_cdk_deploy || DEPLOY_RC=$?
fi

# ──────────────────────────────────────────────────────────────────
# Reconcile expected stacks against their real CloudFormation status.
# ──────────────────────────────────────────────────────────────────
echo ""
echo "── Reconciling deployed stacks against CloudFormation ──"

FAILURES=()
for stack in "${EXPECTED_STACKS[@]}"; do
  st=$(stack_status "$stack")
  case "$st" in
    CREATE_COMPLETE|UPDATE_COMPLETE|IMPORT_COMPLETE)
      echo "  ✓ ${stack}  ${st}" ;;
    NOT_FOUND)
      # No stack by this name — skipped because a dependency failed, or never
      # deployed. This is the silent-partial-deploy case that exited 0 before.
      echo "  ✗ ${stack}  NOT_FOUND (skipped — a dependency failed, or never created)"
      FAILURES+=("${stack}: not created (dependency failed or skipped)") ;;
    *)
      # Everything else is unhealthy: CREATE_FAILED, *_FAILED, any *_IN_PROGRESS
      # left behind, and the ROLLBACK completes. ROLLBACK_COMPLETE /
      # UPDATE_ROLLBACK_COMPLETE end in _COMPLETE but are terminal FAILURES, so
      # they must NOT be mistaken for health.
      echo "  ✗ ${stack}  ${st}"
      FAILURES+=("${stack}: ${st}") ;;
  esac
done

# A non-zero cdk exit is always a failure, even when every stack still reads
# healthy from an earlier deploy (an aborted cdk changes nothing, and the old
# statuses reconcile clean). Exit 0 is the case that cannot be trusted alone.
if [[ "$DEPLOY_RC" -ne 0 ]]; then
  FAILURES+=("cdk deploy exited ${DEPLOY_RC}: nothing above may have been deployed")
fi

echo ""
if [[ ${#FAILURES[@]} -gt 0 ]]; then
  echo "✗ Deploy INCOMPLETE — ${#FAILURES[@]} of ${#EXPECTED_STACKS[@]} expected stack(s) not healthy:"
  for f in "${FAILURES[@]}"; do echo "  - $f"; done
  echo ""
  echo "  Note: cdk may have exited ${DEPLOY_RC} — a mid-fleet failure can skip"
  echo "  every downstream stack and still report success, which is why this"
  echo "  reconciliation exists. Fix the failed stack and re-run"
  echo "  ./scripts/deploy.sh (it is idempotent — healthy stacks are no-ops)."
  exit 1
fi
# A fresh account: Aurora exists only now, so the baseline runs here.
if [[ "$MIGRATE_AFTER_DEPLOY" == "true" ]] && aurora_live; then
  echo "── Schema migrations (fresh cluster baseline) ──"
  if ! run_migrate apply --schema-only; then
    echo "✗ Stacks are healthy but the schema migration failed; rerun: python -m schema.migrate apply --schema-only"
    exit 1
  fi
  if ! run_roles; then
    echo "✗ Stacks are healthy but the service logins failed; rerun: python3 schema/apply_all_seed.py --roles-only"
    exit 1
  fi
fi
echo "✓ Deploy complete — all ${#EXPECTED_STACKS[@]} expected stack(s) healthy"
