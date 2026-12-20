> **Superseded for this deployment.** This page describes the Fly.io plan, which
> needs a card on file. The free, no-card deployment is in `DEPLOY-FREE.md`,
> with the phone guide in `PHONE-GUIDE.md`.

# Deploying Orbis

One page, exact commands, no memory required. If you are reading this cold: the
server is a single Node process with a SQLite database and a media folder, and it
needs one machine and one persistent volume. Everything below has been run except
the parts that need a Fly account, which is marked as such.

Cost, from Fly's published pricing on 2026-12-17: **≈ $3.77/month** — a
`shared-cpu-1x` machine with 512 MB is $3.69, and a 0.5 GB volume is $0.075 at
$0.15/GB-month. Egress is the variable: $0.12/GB to Africa and India, $0.02 to
North America and Europe.

---

## 0. What you need before starting

- `flyctl` installed (`curl -L https://fly.io/install.sh | sh`) and `fly auth login`.
- **A payment method on the Fly organisation.** Fly requires a card on file for
  every organisation: *"All organizations (except for Linked Organizations)
  require a credit card on file."* There is no card-free path on Fly.
- The content artifact: `orbis-content/orbis.db` (18 MB) and
  `orbis-content/media/` (361 MB). They are not in the repo.

Free tiers that look tempting and do not work, so nobody re-litigates them:
Render's free web services have an **ephemeral filesystem** (a SQLite database and
uploads are lost on every spin-down, and free instances cannot attach a disk), and
the serverless platforms (Workers, Vercel, Deno Deploy) have no filesystem at all.
This server is SQLite plus 361 MB of media on local disk.

---

## 1. Create the app and the volume (once)

```bash
cd orbis-backend
fly apps create orbis-backend            # or: fly launch --no-deploy, then edit fly.toml
fly volumes create orbis_data --region fra --size 1
```

Volume size: **1 GB** is the honest choice. It holds 18 MB of database plus
361 MB of media with room for uploads; 0.5 GB also fits today but leaves almost
no headroom for user uploads. At $0.15/GB-month, 1 GB is $0.15/month.

`fly.toml` in the repo is the deployment contract and is already correct:

```toml
app = "orbis-backend"
primary_region = "fra"

[build]
  dockerfile = "Dockerfile"

[env]
  NODE_ENV = "production"
  PORT = "4000"
  DB_PATH = "/app/data/orbis.db"
  UPLOAD_DIR = "/app/data/uploads"
  TRUST_PROXY = "1"

[[mounts]]
  source = "orbis_data"
  destination = "/app/data"

[http_service]
  internal_port = 4000
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 1

  [[http_service.checks]]
    grace_period = "10s"
    interval = "30s"
    method = "GET"
    path = "/health"
    timeout = "5s"

[[vm]]
  size = "shared-cpu-1x"
  memory = "512mb"
```

The volume is mounted at `/app/data` and **both** the database and the uploads
live inside it, so they can never be split across two mounts. The image's own
`ENV UPLOAD_DIR=/app/uploads` is overridden by the `[env]` block above; do not
remove that block or uploads will land outside the volume and vanish on redeploy.

## 2. Secrets and environment, before the first boot

Required (the process exits if it is missing in production, by design):

```bash
fly secrets set JWT_ACCESS_SECRET="$(openssl rand -hex 32)"
```

Optional, and what each one does if unset:

| Variable | Default | Set it when |
| --- | --- | --- |
| `CORS_ORIGIN` | `*` | the app is a web client on a known origin; native clients do not need it |
| `PUBLIC_BASE_URL` | empty | you want absolute media URLs in responses; empty means relative `/uploads/...` |
| `AI_API_KEY` | empty | the assistant should answer; with no key `/ai/chat` returns a clear "not configured" error and `/ai/status` says so |
| `AI_MODEL`, `AI_BASE_URL`, `AI_PROVIDER` | `gpt-4o-mini`, OpenAI, `openai-compatible` | a different model or a compatible endpoint |
| `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS` | 900, 30 | you want different session lengths |
| `AUTH_RATE_LIMIT_MAX`, `API_RATE_LIMIT_MAX` | 20, 600 per 15 min | load testing; leave them alone in production |
| `SEARCH_ENGINE` | `auto` | `like` forces the LIKE path, for proving search without FTS5 |
| `STORAGE_DRIVER` | `local` | object storage later; the seam exists, the driver does not yet |
| `MAX_UPLOAD_MB` | 10 | larger uploads |

Nothing secret belongs in the repo or in `fly.toml`. The only secret today is
`JWT_ACCESS_SECRET`.

## 3. Deploy

```bash
fly deploy
```

That builds `Dockerfile` (multi-stage: native modules built once, then the runtime
image), pushes, and starts one machine with the volume attached. First boot takes
about a minute.

## 4. Seed the database and media onto a fresh volume

The volume starts empty, so the server would start against an empty database. Copy
the content artifact in once:

```bash
# from the directory that holds orbis-content/
tar czf orbis-content.tgz -C orbis-content orbis.db media
fly sftp shell -a orbis-backend
#   put orbis-content.tgz /app/data/orbis-content.tgz
#   bye
fly ssh console -a orbis-backend -C "sh -c 'cd /app/data && tar xzf orbis-content.tgz && mkdir -p uploads && cp -r media/. uploads/ && mv orbis.db /app/data/orbis.db && rm -rf media orbis-content.tgz && ls -la /app/data && ls /app/data/uploads | wc -l'"
fly apps restart orbis-backend
```

Why the copy into `uploads/`: `UPLOAD_DIR` is `/app/data/uploads` and every media
URL in the database is `/uploads/<file>`, so the files have to sit in that folder
under those exact names.

The tar is ~340 MB, so the `put` takes a few minutes on a home connection.

**Alternative without sftp**: bake the content into the image by copying
`orbis-content/media` and the database into the build context and adding
`COPY orbis-content ./orbis-content` to the Dockerfile, then have an entrypoint
copy them onto the volume when it is empty. That makes every deploy a 340 MB image
push. The sftp copy above is one time and is what I would do.

## 5. Prove it is up

```bash
curl -s https://orbis-backend.fly.dev/health
# {"status":"ok","service":"orbis-backend","version":"1.0.0","env":"production","database":"ok","ai":{"configured":false,"model":null}}

# a seeded account, same password for all content accounts
curl -s -X POST https://orbis-backend.fly.dev/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"adel.elkholy@orbis.eg","password":"Orbis1234!"}'

# with the accessToken from that response
curl -s "https://orbis-backend.fly.dev/feed/for-you?limit=3" -H "Authorization: Bearer $TOKEN"
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' https://orbis-backend.fly.dev/uploads/reel-002.mp4
```

Expected: 400 users, 2,000 posts, and a media file of a few megabytes. If the feed
comes back empty, the database did not land on the volume — check
`fly ssh console -C "ls -la /app/data"`.

## 6. Operating it

```bash
fly logs                      # tail
fly status                    # machine and volume state
fly apps restart orbis-backend
fly ssh console               # a shell in the container
fly volumes list              # confirm orbis_data is attached
```

The machine is configured to stay running (`min_machines_running = 1`) because
SQLite is a single-writer database and a cold start per request would add seconds
to the first call of the day.

## 7. When media outgrows the volume

361 MB is fine on a 1 GB volume. When uploads grow past it, media moves to an
object store with no client change: the URL shape stays `/uploads/<file>` and the
server streams the bytes through, so the app never learns where they live. The
swap is configuration, not code:

```
fly secrets set STORAGE_DRIVER=bucket \
  MEDIA_BUCKET=orbis-media \
  MEDIA_BUCKET_ENDPOINT=https://<account>.r2.cloudflarestorage.com \
  MEDIA_BUCKET_REGION=auto \
  MEDIA_BUCKET_KEY=... \
  MEDIA_BUCKET_SECRET=...
```

Then copy the existing files from the volume into the bucket once, and redeploy.
R2 is the candidate ($0.0185/GB-month, no egress fee), but any S3-compatible
store works: the driver signs its own requests, so there is no SDK and no vendor
lock-in. A half-configured bucket refuses to boot instead of starting and losing
the first photo. Full detail, and what the tests do and do not prove, is in
`MEDIA-STORAGE.md`.

## 8. What is not done

- No bucket exists. The driver is built and tested against a stand-in origin
  (see `MEDIA-STORAGE.md`), but no real object store has been used.
- There is no push notification path: notifications are in-app rows the client
  polls. See `PUSH-NOTIFICATIONS.md`.
- There is no CI pipeline; `fly deploy` is run by hand.
- The database is not backed up automatically. A volume snapshot is one command:
  `fly volumes snapshots create <volume-id>`, and Fly keeps the first 10 GB of
  snapshot storage free each month.
