# Orbis on a free host: one signup, no card, no terminal

This is the deployment that fits a person with no money and no card. It has two
halves: **Render** runs the server (free web service, no card), and **Backblaze
B2** holds the database (10 GB free, no card) so nothing is lost when the free
server restarts.

```
phone  ──▶  https://<service>.onrender.com  ──▶  Node + Express + SQLite
                                                  │  ▲
                                        every transaction, restored on boot
                                                  ▼  │
                                          Backblaze B2 bucket (10 GB free)
```

Files this kit adds to the repository:

| File | What it is |
| --- | --- |
| `render.yaml` | Render Blueprint: free plan, build command, start command, health check, env vars |
| `deploy/start.sh` | Boot: restore the database, then run the server under Litestream |
| `deploy/litestream.yml` | Litestream replica config, all values from environment variables |
| `deploy/fetch-litestream.mjs` | Build step: download the Litestream binary, verify its SHA-256 |
| `.node-version` | Pins Node 22 so the native modules (`better-sqlite3`, `bcrypt`) find a prebuilt binary |

Nothing in the existing server changed. `npm start` still runs it locally with no
bucket and no Litestream.

---

## 1. Why Render

- **No card.** Render's own docs: free web services need no payment method; if you
  run out of free hours they suspend the service, they do not bill you.
- **It runs a long-lived Node process**, which this server needs: it holds a
  SQLite file and a background worker that publishes to the feed every 60–120 s.
  Serverless platforms (Vercel, Netlify, Deno Deploy, Cloudflare Workers) have no
  filesystem and no long-running loop, so the worker and the database both die
  there.
- **Health checks and a dashboard a phone can use.** No terminal at any point.

What it does not give you: a disk. Render's free web services have an ephemeral
filesystem and persistent disks are paid-only, so **a SQLite file on a free
instance is deleted on every redeploy, restart and idle spin-down.** That is not
a bug in this app; it is the free tier. Section 2 is the answer to it.

Fly.io was the existing plan in `DEPLOY.md` and it is the wrong host for this
person: Fly requires a card on file for every organisation, and the existing plan
also assumed a 361 MB media artifact that is not in the repository.

## 2. The database: what free actually costs

| Option | Free? | Card? | Works with this code? |
| --- | --- | --- | --- |
| SQLite on the free instance's disk | yes | no | **No.** Wiped on restart, redeploy, spin-down. |
| Render free Postgres | yes, 1 GB | no | **No**, not without a rewrite: the data layer is synchronous `better-sqlite3` (359 `db.prepare()` call sites in 63 files), and the schema uses SQLite-only things: `PRAGMA`, `COLLATE NOCASE`, FTS5 `MATCH`, `INSERT OR IGNORE`, table-rebuild migrations. It also expires 30 days after creation. |
| Turso / libSQL (free, no card, SQLite-compatible) | yes | no | **No**, not without the same rewrite: `@libsql/client` is async, so every one of those call sites and every enclosing route handler has to become `async`. That is a rewrite of the whole app, not a config change. |
| **SQLite on the local disk + Litestream to Backblaze B2** | yes | no | **Yes.** No application code changes. Restores before the server opens the database, ships every committed transaction back to the bucket. |

**Backblaze B2** is the free store. Backblaze's own pricing page, read 20 Dec 2026,
says "First 10GB storage is always free" and that Class A, B and C API calls are
free on pay-as-you-go. The card question: Backblaze's sign-up page is reported
by two independent plan trackers (read Oct–Dec 2026) as asking for no credit
card, and a private bucket needs no payment history while a public one does. The
card statement sits on the sign-up form itself, so the first person to make an
account is the one who confirms it. Nothing here charges anything if it turns
out to want a card; the account is simply not made.

Litestream speaks S3, B2 speaks S3, so the bucket is just a replica target. The
database today is about 1 MB; 10 GB is not the limit anyone will hit here.

The exact variables, and nothing else:

```
BACKUP_BUCKET      the bucket name, e.g. orbis-ahmed
BACKUP_ENDPOINT    the bucket's S3 endpoint, e.g. s3.us-west-004.backblazeb2.com
BACKUP_KEY_ID      the keyID from the application key
BACKUP_APP_KEY     the applicationKey from the application key
```

`BACKUP_REGION` is optional: `deploy/start.sh` derives `us-west-004` from that
endpoint shape. Set it by hand for any other S3-compatible store.

The same bucket also holds uploaded media: when `BACKUP_BUCKET` is set and
`STORAGE_DRIVER` is not, the boot script points the server's existing bucket
driver (`MEDIA_BUCKET*`) at it, so photos and videos survive a restart too.

**If you leave the four `BACKUP_*` values empty**, the service still runs and
still answers. It just starts from an empty database every time Render restarts
it. The boot log says so in one line.

**If they are set but wrong**, the process refuses to start (three tries, five
seconds apart, then a fatal message). It does not fall back to an empty
database: starting fresh while a backup exists is how a backup gets overwritten
by an empty one on the next sync.

## 3. What was actually run here

Everything below was run on a Linux box against this exact repository plus this
kit, with `NODE_ENV=production` and environment variables only: no `.env`, no
`data/` directory, no database file, no seed.

| Check | Result |
| --- | --- |
| Empty directory, env vars only, `deploy/start.sh` | `GET /health` → `200 {"status":"ok",...,"database":"ok"}`, schema created on first boot |
| Register a user, create a post | `201`, user and post returned |
| Restart on the same path | login works, post still there |
| Litestream → S3-compatible store (local stub, path-style, endpoint + region + key + secret from env) | objects written to `orbis/0000/...ltx` within 1 s |
| SIGTERM, then **delete the whole data directory**, then boot again | log: `restore completed`; login works; the post is back |
| Bucket unreachable | three retries, then `FATAL: ... Refusing to start with an empty database` and exit 1 |
| Bucket set, credentials empty | fails the same way (no silent empty start) |
| No `BACKUP_BUCKET` | server runs, warns that data will be lost on restart |
| No `JWT_ACCESS_SECRET` with `NODE_ENV=production` | `FATAL: JWT_ACCESS_SECRET must be set...`, exit 1 |
| Media upload with the bucket driver | file written to the bucket, fetched back through `/uploads/<key>`, bytes identical |
| Memory, app + Litestream | ~46 MB + ~46 MB resident, against the free tier's 512 MB |
| `deploy/fetch-litestream.mjs` | downloads Litestream 0.5.21, verifies the published SHA-256, `litestream version` → `0.5.21` |

## 4. What was NOT run, and cannot be claimed

- **No Render deploy.** There is no Render account here, so `render.yaml` is
  written against Render's published Blueprint spec and free-tier limits, not
  proven by a deploy. Nothing in this kit has been through Render's builder.
- **No real Backblaze bucket.** The replication path was proven against a local
  S3-compatible stub with the same env-var shape (endpoint, region, key, secret,
  path-style). B2-specific behaviour (its SigV4 acceptance, its region in the
  signature) is unproven until the first real boot.
- **No test of Render's idle spin-down** (15 minutes) or the ~1 minute wake. The
  restore path was proven by deleting the disk by hand, which is what a
  spin-down does to it.
- **The native build on Render's image** (`better-sqlite3`, `bcrypt`) was proven
  on Node 22 here. `.node-version` pins 22 so Render fetches the same prebuilt
  binaries; if Render's builder still compiles from source it needs python3 and
  a C++ toolchain, which its Node image normally has.

## 5. Operating it

- **First request after a quiet hour takes about a minute.** Free instances sleep
  after 15 idle minutes; Render shows a loading page while it wakes. Not broken.
- **750 instance hours a month.** One always-awake service is 730 hours, so one
  service fits; a second free service does not.
- **The instance can be restarted at any time.** Every boot restores from the
  bucket, so a restart costs a few seconds, not data.
- **Worst case loss is about one second** of writes (`sync-interval: 1s` in
  `deploy/litestream.yml`), and only if the process is killed without SIGTERM.
- **One instance only.** SQLite has a single writer; do not scale this service
  past one instance.
- **`ffmpeg` is not on the free image.** `WORKER_VISUAL_ENABLED` then logs a skip
  instead of decoding video frames. Nothing else depends on it.
- **The service talks to the internet on its own** (news feeds every 60 s, the
  bucket every second when something changed). Render reserves the right to
  suspend a free service that initiates "an uncommonly high volume" of traffic;
  this is nowhere near that, but if the instance is ever suspended for it, set
  `WORKER_NEWS_ENABLED=0` to quiet it down.
- **No backups beyond the bucket.** The bucket *is* the backup. Litestream keeps
  snapshots for 24 hours by default; raise `snapshot.retention` in
  `deploy/litestream.yml` if longer history matters.
- **Backup drill**, if you ever need to prove it: delete the service's disk by
  redeploying, then check that an account created before the redeploy can still
  log in. That is exactly the test in section 3.
- **Moving to a paid plan later** is a config change, not a code change: attach a
  disk at `/opt/render/project/src/data`, drop the `BACKUP_*` variables, and the
  boot script goes back to running the server directly. Litestream can stay as
  off-host backup by keeping the variables and adding the disk.
