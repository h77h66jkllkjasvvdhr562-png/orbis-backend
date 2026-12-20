# Creating the Render service with the API, no dashboard

Short answer: **yes.** Everything except the account itself can be done with an
API key: the service, the free plan, the region, the build and start commands,
the health check, and the environment variables. The one thing the API cannot
create is a Blueprint: `/blueprints` is list-only, and `/blueprints/validate`
only checks a file. So the API path creates the web service directly, and
`render.yaml` stays in the repository as the equivalent for the dashboard route.

Checked against Render's published OpenAPI spec (`render-public-api-1.json`,
version 1.0.0) on 20 Dec 2026.

## 0. The key

Dashboard: **Account Settings → API Keys → Create API Key**. Give it access to
the workspace, and at least **Services: write**. `All` is the simplest choice for
a one-time setup. The key is shown once.

## 1. The workspace id

```bash
export RENDER_API_KEY='...'
export OWNER_ID=$(curl -sS https://api.render.com/v1/owners \
  -H "Authorization: Bearer $RENDER_API_KEY" | jq -r '.[0].owner.id')
echo "$OWNER_ID"
```

## 2. Create the service

```bash
export REPO_URL='https://github.com/<user>/orbis-backend'

curl -sS -X POST https://api.render.com/v1/services \
  -H "Authorization: Bearer $RENDER_API_KEY" \
  -H "Content-Type: application/json" \
  -d @- <<JSON | tee /tmp/orbis-service.json | jq -r '.service.id, .service.serviceDetails.url'
{
  "type": "web_service",
  "name": "orbis-backend",
  "ownerId": "$OWNER_ID",
  "repo": "$REPO_URL",
  "branch": "main",
  "autoDeployTrigger": "off",
  "envVars": [
    { "key": "NODE_ENV",        "value": "production" },
    { "key": "DB_PATH",         "value": "data/orbis.db" },
    { "key": "UPLOAD_DIR",      "value": "uploads" },
    { "key": "TRUST_PROXY",     "value": "1" },
    { "key": "CORS_ORIGIN",     "value": "*" },
    { "key": "JWT_ACCESS_SECRET", "generateValue": true }
  ],
  "serviceDetails": {
    "runtime": "node",
    "plan": "free",
    "region": "frankfurt",
    "healthCheckPath": "/health",
    "numInstances": 1,
    "envSpecificDetails": {
      "buildCommand": "npm ci --omit=dev && node deploy/fetch-litestream.mjs",
      "startCommand": "bash deploy/start.sh"
    }
  }
}
JSON
```

The two lines it prints are the service id and the public URL. The URL is live
only once the first deploy finishes.

## 3. Wait for the deploy

Creating a service usually starts a deploy by itself. Check, and start one if
there is none:

```bash
SERVICE_ID=$(jq -r '.service.id' /tmp/orbis-service.json)

DEPLOY_ID=$(curl -sS "https://api.render.com/v1/services/$SERVICE_ID/deploys?limit=1" \
  -H "Authorization: Bearer $RENDER_API_KEY" | jq -r '.[0].deploy.id // empty')

if [ -z "$DEPLOY_ID" ]; then
  DEPLOY_ID=$(curl -sS -X POST "https://api.render.com/v1/services/$SERVICE_ID/deploys" \
    -H "Authorization: Bearer $RENDER_API_KEY" -H 'Content-Type: application/json' -d '{}' \
    | jq -r '.id')
fi

for i in $(seq 1 40); do
  STATUS=$(curl -sS "https://api.render.com/v1/services/$SERVICE_ID/deploys/$DEPLOY_ID" \
    -H "Authorization: Bearer $RENDER_API_KEY" | jq -r '.status')
  echo "$(date +%H:%M:%S) $STATUS"
  case "$STATUS" in live|build_failed|update_failed|canceled) break;; esac
  sleep 15
done
```

Statuses to expect: `created`, `queued`, `build_in_progress`, `live`. Failures:
`build_failed`, `update_failed`, `canceled`, `pre_deploy_failed`.

## 4. Prove it

```bash
URL=$(jq -r '.service.serviceDetails.url' /tmp/orbis-service.json)
curl -sS "$URL/health" | jq .
```

Expect `"status": "ok"` and `"database": "ok"`. If the service is asleep the
first call takes about a minute; the health check Render runs on deploy is what
decides whether the deploy counts as successful.

## 5. Rung 2 later: add the four bucket values

```bash
curl -sS -X PUT "https://api.render.com/v1/services/$SERVICE_ID/env-vars" \
  -H "Authorization: Bearer $RENDER_API_KEY" -H 'Content-Type: application/json' \
  -d '[
    {"key":"BACKUP_BUCKET","value":"orbis-ahmed"},
    {"key":"BACKUP_ENDPOINT","value":"s3.us-west-004.backblazeb2.com"},
    {"key":"BACKUP_KEY_ID","value":"..."},
    {"key":"BACKUP_APP_KEY","value":"..."}
  ]'

curl -sS -X POST "https://api.render.com/v1/services/$SERVICE_ID/deploys" \
  -H "Authorization: Bearer $RENDER_API_KEY" -H 'Content-Type: application/json' -d '{}'
```

`PUT /env-vars` replaces the whole list, so send every variable you want the
service to have, not only the new ones. Then trigger a deploy: the boot script
only picks the values up on a restart, and that restart is also the first real
test of the restore path.

## What can go wrong, and what it means

- **402 "You must enter payment information"** is a documented response on this
  endpoint. On the free plan it should not appear; if it does, the `plan` value
  is not `free`.
- **`repo` is not resolved**: the API needs a repository it can read. A public
  URL is what this plan relies on. If it refuses, the fallback is the dashboard
  Blueprint, which handles the Git provider connection itself.
- **No auto-deploy on a public repository.** There is no webhook without a
  connected Git provider, so a push does not deploy. Every code change needs a
  `POST /services/{id}/deploys`, which is one call and is what `autoDeployTrigger:
  "off"` says out loud.
- **The service name must be unique in the workspace.** A second attempt with the
  same name returns 409.
- **`render.yaml` and this call must agree.** If one changes, change the other:
  the plan, the region, the two commands, the health path, and the variable list.
