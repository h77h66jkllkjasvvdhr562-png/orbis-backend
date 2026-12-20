#!/usr/bin/env bash
# Creates the GitHub repository, pushes this tree, creates the Render web
# service on the free plan, waits for the deploy, and checks /health.
#
# Everything comes from the environment. No token is ever printed, put in a
# file, or passed on a command line.
#
#   GITHUB_TOKEN      classic token with the repo scope
#   RENDER_API_KEY    Render API key with Services: write
#   GITHUB_USER       the account the repository goes under
#
# Optional:
#   BACKUP_BUCKET BACKUP_ENDPOINT BACKUP_KEY_ID BACKUP_APP_KEY
#                     the four values that keep the database across restarts.
#                     Omit them for rung 1: a live URL that resets on restart.
#   SERVICE_NAME      default orbis-backend
#   REGION            default frankfurt
#
# Test hooks (never set these in real use):
#   GITHUB_API_BASE   default https://api.github.com
#   RENDER_API_BASE   default https://api.render.com/v1
#   GIT_REMOTE        overrides the push URL, for a local rehearsal
#
# Usage: bash deploy/deploy-to-render.sh
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "ERROR: $*" >&2; exit 1; }

: "${GITHUB_TOKEN:?GITHUB_TOKEN is not set}"
: "${RENDER_API_KEY:?RENDER_API_KEY is not set}"
: "${GITHUB_USER:?GITHUB_USER is not set}"

GITHUB_API_BASE="${GITHUB_API_BASE:-https://api.github.com}"
RENDER_API_BASE="${RENDER_API_BASE:-https://api.render.com/v1}"
SERVICE_NAME="${SERVICE_NAME:-orbis-backend}"
REGION="${REGION:-frankfurt}"
REPO_NAME="${REPO_NAME:-orbis-backend}"
BRANCH=main

command -v jq >/dev/null || die "jq is required"
command -v git >/dev/null || die "git is required"

gh_api() {
  curl -sS -H "Authorization: Bearer $GITHUB_TOKEN" -H 'Accept: application/vnd.github+json' "$@"
}
render_api() {
  curl -sS -H "Authorization: Bearer $RENDER_API_KEY" -H 'Content-Type: application/json' "$@"
}

# ---------------------------------------------------------------- 1. the repo
echo "[1/6] checking whether $GITHUB_USER/$REPO_NAME exists"
CODE=$(curl -sS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer $GITHUB_TOKEN" -H 'Accept: application/vnd.github+json' \
  "$GITHUB_API_BASE/repos/$GITHUB_USER/$REPO_NAME")

if [ "$CODE" = "404" ]; then
  echo "[1/6] creating the repository (public, so Render needs no Git connection)"
  gh_api -X POST "$GITHUB_API_BASE/user/repos" \
    -d "{\"name\":\"$REPO_NAME\",\"private\":false,\"auto_init\":false}" \
    > /tmp/orbis-repo.json
  jq -e '.full_name' /tmp/orbis-repo.json > /dev/null || die "GitHub refused to create the repository: $(cat /tmp/orbis-repo.json)"
  echo "[1/6] created $(jq -r '.full_name' /tmp/orbis-repo.json)"
elif [ "$CODE" = "200" ]; then
  echo "[1/6] repository already exists, pushing to it"
else
  die "GitHub answered $CODE for the repository lookup"
fi

# ---------------------------------------------------------------- 2. the push
echo "[2/6] committing the tree"
[ -d .git ] || git init -q -b "$BRANCH"
git config core.hooksPath .githooks 2>/dev/null || true
git add -A
node deploy/preflight.mjs || die "preflight refused the tree; fix it before pushing"
git diff --cached --quiet && echo "[2/6] nothing new to commit" || git commit -q -m "Orbis backend: free-host deploy"

echo "[3/6] pushing to $GITHUB_USER/$REPO_NAME"
REMOTE="${GIT_REMOTE:-https://github.com/$GITHUB_USER/$REPO_NAME.git}"
git remote remove origin 2>/dev/null || true
git remote add origin "$REMOTE"
git -c credential.helper='!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f' \
  push -q -u origin "$BRANCH"
echo "[3/6] pushed $(git ls-files | wc -l) files"

# ------------------------------------------------------------- 3. the service
echo "[4/6] finding the workspace"
render_api "$RENDER_API_BASE/owners" > /tmp/orbis-owners.json
OWNER_ID=$(jq -r '.[0].owner.id // empty' /tmp/orbis-owners.json)
[ -n "$OWNER_ID" ] || die "no workspace on this Render account: $(cat /tmp/orbis-owners.json)"

ENV_JSON='[
  {"key":"NODE_ENV","value":"production"},
  {"key":"DB_PATH","value":"data/orbis.db"},
  {"key":"UPLOAD_DIR","value":"uploads"},
  {"key":"TRUST_PROXY","value":"1"},
  {"key":"CORS_ORIGIN","value":"*"},
  {"key":"JWT_ACCESS_SECRET","generateValue":true}'

if [ -n "${BACKUP_BUCKET:-}" ] && [ -n "${BACKUP_ENDPOINT:-}" ] && [ -n "${BACKUP_KEY_ID:-}" ] && [ -n "${BACKUP_APP_KEY:-}" ]; then
  ENV_JSON="$ENV_JSON,
  {\"key\":\"BACKUP_BUCKET\",\"value\":\"$BACKUP_BUCKET\"},
  {\"key\":\"BACKUP_ENDPOINT\",\"value\":\"$BACKUP_ENDPOINT\"},
  {\"key\":\"BACKUP_KEY_ID\",\"value\":\"$BACKUP_KEY_ID\"},
  {\"key\":\"BACKUP_APP_KEY\",\"value\":\"$BACKUP_APP_KEY\"}"
  echo "[4/6] the four backup values are set: the database will survive restarts"
else
  echo "[4/6] no backup values: rung 1, the database resets when Render restarts it"
fi
ENV_JSON="$ENV_JSON
]"

BODY=$(cat <<JSON
{
  "type": "web_service",
  "name": "$SERVICE_NAME",
  "ownerId": "$OWNER_ID",
  "repo": "${GIT_REMOTE:-https://github.com/$GITHUB_USER/$REPO_NAME}",
  "branch": "$BRANCH",
  "autoDeployTrigger": "off",
  "envVars": $ENV_JSON,
  "serviceDetails": {
    "runtime": "node",
    "plan": "free",
    "region": "$REGION",
    "healthCheckPath": "/health",
    "numInstances": 1,
    "envSpecificDetails": {
      "buildCommand": "npm ci --omit=dev && node deploy/fetch-litestream.mjs",
      "startCommand": "bash deploy/start.sh"
    }
  }
}
JSON
)

echo "[4/6] creating the service $SERVICE_NAME on the free plan in $REGION"
echo "$BODY" | jq -e . > /dev/null || die "the service body is not valid JSON"
echo "$BODY" | render_api -X POST "$RENDER_API_BASE/services" -d @- > /tmp/orbis-service.json
SERVICE_ID=$(jq -r '.service.id // empty' /tmp/orbis-service.json)
[ -n "$SERVICE_ID" ] || die "Render refused the service: $(cat /tmp/orbis-service.json)"
SERVICE_URL=$(jq -r '.service.serviceDetails.url // empty' /tmp/orbis-service.json)
echo "[4/6] service $SERVICE_ID, url $SERVICE_URL"

# -------------------------------------------------------------- 4. the deploy
echo "[5/6] waiting for the deploy"
DEPLOY_ID=$(render_api "$RENDER_API_BASE/services/$SERVICE_ID/deploys?limit=1" | jq -r '.[0].deploy.id // empty')
if [ -z "$DEPLOY_ID" ]; then
  DEPLOY_ID=$(render_api -X POST "$RENDER_API_BASE/services/$SERVICE_ID/deploys" -d '{}' | jq -r '.id')
  echo "[5/6] started deploy $DEPLOY_ID"
fi

for _ in $(seq 1 60); do
  STATUS=$(render_api "$RENDER_API_BASE/services/$SERVICE_ID/deploys/$DEPLOY_ID" | jq -r '.status // "unknown"')
  echo "[5/6] $(date +%H:%M:%S) $STATUS"
  case "$STATUS" in
    live) break ;;
    build_failed|update_failed|canceled|pre_deploy_failed) die "the deploy ended $STATUS; check the build log in the Render dashboard" ;;
  esac
  sleep 10
done
[ "${STATUS:-}" = "live" ] || die "the deploy did not finish in ten minutes"

# ---------------------------------------------------------------- 5. the proof
echo "[6/6] checking $SERVICE_URL/health"
HEALTH=$(curl -sS --max-time 120 "$SERVICE_URL/health" || true)
echo "$HEALTH" | head -c 400; echo
echo "$HEALTH" | jq -e '.status == "ok" and .database == "ok"' > /dev/null \
  || die "the service answered, but not healthy: $HEALTH"

echo
echo "LIVE: $SERVICE_URL"
echo "health: $SERVICE_URL/health"
[ -n "${BACKUP_BUCKET:-}" ] || echo "rung 1: data resets on restart. Add the four BACKUP_* values and redeploy for rung 2."
