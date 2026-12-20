# Railway: the free host this repository runs on

Render refused to create any service for this account with HTTP 402, "Payment
information is required", on a Hobby workspace with no card and zero services. A
free static site was refused the same way, so the gate is the account, not the
request. No card means no Render.

Railway's Free plan, from Railway's own docs (read 20 Dec 2026):

- **$0 a month, $5 of resource usage every month, and it resets every billing
  cycle.** It is not a one-time trial credit.
- No credit card required.
- 1 project with up to 3 services, each up to 1 vCPU and 0.5 GB RAM.
- **1 volume of 0.5 GB**, which is where the database and the uploads live.
- A `*.up.railway.app` address per service.
- Services sleep after 5 to 10 minutes without outbound traffic and wake on the
  next request. A sleeping service costs nothing.
- When the $5 is used up, services stop until the next cycle. The volume and its
  files are kept.

That last pair is why the background worker runs on a one-hour interval here
instead of every minute: a service that keeps making outbound requests never
sleeps, and a service that never sleeps spends its whole allowance.

## What runs

`Dockerfile` at the repository root. Node 22, `npm ci --omit=dev`, Litestream
downloaded and checksum-verified at build time, then `bash deploy/start.sh`,
which runs the server on `$PORT`. The container runs as root because a platform
volume is mounted root-owned and the server writes into it.

## The volume

Mounted at `/app/data`. `DB_PATH` and `UPLOAD_DIR` both point inside it, so the
database and every uploaded file survive a restart, a redeploy and a sleep.

## Environment variables

| Variable | Needed | Value |
| --- | --- | --- |
| `NODE_ENV` | yes | `production` |
| `JWT_ACCESS_SECRET` | yes | a long random string; the server refuses to start in production without it |
| `TRUST_PROXY` | yes | `1` |
| `WORKER_INTERVAL_SECONDS` | yes, on the free plan | `3600`, so the service still sleeps |
| `WORKER_NEWS_INTERVAL_SECONDS` | yes, on the free plan | `3600` |
| `DB_PATH` | no | the image already sets `/app/data/orbis.db` |
| `UPLOAD_DIR` | no | the image already sets `/app/data/uploads` |
| `BACKUP_BUCKET`, `BACKUP_ENDPOINT`, `BACKUP_KEY_ID`, `BACKUP_APP_KEY` | no | only if the database should also be copied off the volume; not needed here |

No `BACKUP_*` values are needed: the volume is the persistence. Litestream stays
dormant without them.

## Driving it from a token

The Railway CLI does the whole thing, with an account token in
`RAILWAY_API_TOKEN`:

```bash
railway init --name orbis-backend --json     # creates the project
railway up --detach -y                       # builds and deploys this directory
railway variable set --set NODE_ENV=production ...
railway domain                               # gives https://<service>.up.railway.app
```

The volume is the one thing the CLI has no subcommand for; it is created through
the public GraphQL API (`railway api`) or in the dashboard under the service's
Settings.

## What is different from Render

- The site sleeps after 5 to 10 idle minutes, so the first visit afterwards waits
  a few seconds.
- The feed's automatic filling runs hourly, not every minute.
- 0.5 GB of RAM instead of 512 MB, and one region.
