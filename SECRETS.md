# Every variable the service reads, and what breaks without it

Three groups: what must be there for the process to boot at all, what must be
there for data to survive a restart, and what turns a feature on.

`render.yaml` already sets the first group. The second group is four values from
one Backblaze bucket. The third group is empty by default and each one is a
feature you either want or do not.

## 1. Required to boot

| Variable | Secret | If it is missing |
| --- | --- | --- |
| `NODE_ENV` | no | Set to `production` in `render.yaml`. With any other value the server boots in development mode: the JWT check below is skipped and the AI/trends routes are open. |
| `JWT_ACCESS_SECRET` | **yes** | **The process exits 1** before listening: `FATAL: JWT_ACCESS_SECRET must be set to a random string of at least 32 characters when NODE_ENV=production`. Render generates it (`generateValue: true`); nobody types it. Changing it logs every user out, nothing else. |
| `PORT` | no | Render sets it. The server listens on `0.0.0.0:$PORT`; a wrong value fails the health check and the deploy is marked failed. |

Nothing else is required. The database file, its directory and the uploads
directory are created on first boot.

## 2. Required for the data to survive a restart

Free instances have no disk that persists. With these four empty the service
runs perfectly and starts from an empty database every time Render restarts it.
With them set, every write is copied to the bucket within a second and the
database is restored before the server opens it.

| Variable | Secret | What it is | If it is missing |
| --- | --- | --- | --- |
| `BACKUP_BUCKET` | no | Bucket name, e.g. `orbis-ahmed` | No replication; boot log says data will be lost on restart |
| `BACKUP_ENDPOINT` | no | Bucket S3 endpoint, e.g. `s3.us-west-004.backblazeb2.com` (the scheme is added if you leave it off) | Boot fails after three tries: `FATAL: the backup bucket could not be read...` |
| `BACKUP_KEY_ID` | **yes** | `keyID` of a bucket-scoped application key | Boot fails the same way |
| `BACKUP_APP_KEY` | **yes** | `applicationKey` of the same key (shown once, at creation) | Boot fails the same way |
| `BACKUP_REGION` | no | Signature region. Derived from a Backblaze endpoint automatically; set it for any other S3-compatible store | Falls back to `us-east-1`, which makes Backblaze reject the signature |

A partial set is treated as an error, not as "use the disk": a service that
starts empty while a backup exists would overwrite the backup on the next sync.

## 3. Optional: turns a feature on

| Variable | Secret | What it enables | What happens without it |
| --- | --- | --- | --- |
| `AI_API_KEY` | **yes** | `POST /ai/chat` answers, and the trends desk asks the model to judge borderline items | `/ai/status` says `configured: false`; `POST /ai/chat` answers **503 `AI_NOT_CONFIGURED`** with a clear message and invents nothing; the rules-based judge still runs |
| `AI_BASE_URL`, `AI_MODEL`, `AI_PROVIDER`, `AI_TIMEOUT_MS` | no | Which OpenAI-compatible endpoint and model | Defaults: OpenAI, `gpt-4o-mini`, 30 s |
| `YOUTUBE_API_KEY` | **yes** | The video source that fills reels from YouTube (`WORKER_SOURCE=youtube`) | Only matters with that source on; it then reports `YOUTUBE_KEY_MISSING` instead of fetching nothing quietly. The default source is `mock`, which needs no key |
| `WORKER_ADMIN_TOKEN` | **yes** | The six operator routes under `/trends/*`, sent as the `x-worker-token` header | In production those routes answer **403 `WORKER_TOKEN_NOT_CONFIGURED`**. The worker itself still runs |
| `MEDIA_BUCKET`, `MEDIA_BUCKET_ENDPOINT`, `MEDIA_BUCKET_REGION`, `MEDIA_BUCKET_KEY`, `MEDIA_BUCKET_SECRET`, `STORAGE_DRIVER` | keys are secret | Uploaded photos and videos go to an object store | Filled in automatically from the `BACKUP_*` values, so one bucket holds both the database and the media. Set `STORAGE_DRIVER=local` to keep uploads on the (ephemeral) disk instead |

## 4. Ordinary settings, with their defaults

None of these are secret and none are needed on Render.

| Variable | Default | Note |
| --- | --- | --- |
| `DB_PATH` | `data/orbis.db` | `render.yaml` sets it; `deploy/start.sh` makes it absolute |
| `UPLOAD_DIR` | `uploads` | Where local uploads land when no bucket is configured |
| `TRUST_PROXY` | unset | `render.yaml` sets `1` so rate limits see the real client IP behind Render's proxy |
| `CORS_ORIGIN` | `*` | Narrow it when a web client has a fixed origin; native apps send no Origin |
| `PUBLIC_BASE_URL` | empty | Empty returns relative media URLs (`/uploads/x.jpg`). Set it to the service URL if a client needs absolute ones |
| `MAX_UPLOAD_MB` | `10` | |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_TOKEN_TTL_DAYS` | `900` / `30` | |
| `AUTH_RATE_LIMIT_MAX` / `API_RATE_LIMIT_MAX` | `20` / `600` per 15 min | Leave alone in production |
| `FRIEND_REQUESTS_PER_HOUR` | `20` | |
| `SEARCH_ENGINE` | `auto` | `like` forces the non-FTS fallback, for testing only |
| `WORKER_ENABLED` | `1` | `0` stops the trends desk from scheduling anything |
| `WORKER_SOURCE` | `mock` | `youtube` needs `YOUTUBE_API_KEY` |
| `WORKER_NEWS_ENABLED` | `1` | Fetches the news feeds every 60 s; the only outbound traffic by default |
| `WORKER_VISUAL_ENABLED` | `1` | Needs `ffmpeg`, which the free image does not have: it logs a skip and continues |
| `WORKER_*` (publishing caps, scoring, retention, quota) | see `.env.example` | Tuning only |

## Where each secret lives

- **In the repository:** nothing. `render.yaml` contains no secret; it names
  variables and asks Render to generate or prompt for them.
- **In Render:** `JWT_ACCESS_SECRET` (generated), and the four `BACKUP_*` values
  once they are pasted in the dashboard. They are write-only in the UI after
  that.
- **In Backblaze:** the application key exists once, at creation. If it is lost,
  delete it and make a new one; nothing else depends on it.
- **In the bucket:** the database snapshots and media. Anyone with the key can
  read them, which is why the bucket is private.
