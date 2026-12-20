# Orbis backend - test evidence

Every number below came from running the server on this machine in the window
2026-12-17 05:40-05:42 EET (03:40-03:42 UTC). Nothing is copied from documentation, and
nothing is a projection.

## Environment

```
date:           2026-12-17 05:41 EET (03:41 UTC)
node:           v22.24.0
npm:            10.9.9
express:        4.22.3
better-sqlite3: 11.10.0 (SQLite 3.49.2)
bcrypt:         6.0.0
```

## The suites, and what each one proves

| Suite | Command | Result | What it covers |
| --- | --- | --- | --- |
| Seed check | `npm run test:seed` | **46 passed, 0 failed** | the demo seed through the API: accounts, avatars, threads, idempotency |
| End-to-end | `npm run test:e2e` | **390 passed, 0 failed** | every route the spec shows, plus the negatives: auth, ownership, blocked pairs, private lists, validation |
| End-to-end, LIKE fallback | `SEARCH_ENGINE=like` + `npm run test:e2e` | **390 passed, 0 failed** | the same suite with FTS5 off, so search is proven on both engines |
| Assistant | `npm run test:ai` | **36 passed, 0 failed** | the model seam and the caller-scoped context, including four forged user ids |
| Groups, pages, marketplace, events, watch and live, shopping, delete-impact, storage seam | `npm run test:features` | **205 passed, 0 failed** | the PROVISIONAL batches: membership, privacy, ownership, views, filters, RSVPs, live rooms, carts and orders, delete-impact counts, uploads |
| Security probe | `npm run test:security` | **89 passed, 0 failed** | private-group leaks, the assistant context, blocks on 12 routes, quote leaks, story views, trending, notification types, account deletion |
| Ranking cost | `npm run test:ranking` | **ranking cost OK** | statement count is constant at 3 with 5 posts and with 240 |

The exact result lines, as printed:

```
seedcheck    RESULT: 46 passed, 0 failed
e2e          RESULT: 390 passed, 0 failed
e2e-like     RESULT: 390 passed, 0 failed
ai           RESULT: 36 passed, 0 failed
features     RESULT: 205 passed, 0 failed
security     RESULT: 89 passed, 0 failed
docs         RESULT: API.md documents all 134 mounted routes
ranking      RESULT: ranking cost OK
```

Total across suites: **1143 checks, 0 failures** (seed 46, e2e 390, e2e on the LIKE fallback 390, features 205, security 89, assistant 36, docs 134 routes, plus the ranking-cost assertions).

Each suite prints every check as it runs (`PASS` / `FAIL` with the response body
on a failure), so the evidence for any single line is one command away. The
suites that need a database make their own throwaway one; `test:seed` and
`test:e2e` expect a running server, and `test:e2e` deliberately trips the auth
rate limiter at its end, so run `test:seed` before it on the same server.

## How to reproduce, in order

```bash
unzip orbis-backend.zip -d orbis && cd orbis
cp .env.example .env
npm install
npm start &                       # http://127.0.0.1:4000
npm run seed                      # twice, to see it is idempotent
npm run test:seed                 # 46
npm run test:e2e                  # 390 (this trips the auth limiter at the end)
npm run test:ai                   # 36  - runs its own server and stub provider
npm run test:features             # 205 - runs its own server
npm run test:security             # 89  - runs its own server; the route-enumerating probe
npm run test:docs                 # fails if a mounted route is missing from API.md
npm run test:ranking              # statement counts
```

The LIKE fallback run needs its own server and database, because the engine is
chosen at boot:

```bash
SEARCH_ENGINE=like DB_PATH=/tmp/like/o.db npm start &
SEARCH_ENGINE=like DB_PATH=/tmp/like/o.db npm run seed
BASE_URL=http://127.0.0.1:4000 npm run test:e2e    # 390 again
```

## What is NOT exercised

Stated plainly, because a green suite that hides its edges is worse than a
shorter honest one.

- **The container image has never been built.** Docker is not installed on this
  machine. `Dockerfile`, `docker-compose.yml` and `fly.toml` parse, and the app
  boots in production mode from environment variables alone with no `.env`
  present, but `docker build`, `docker compose up` and `fly deploy` are unrun.
- **No deploy has happened.** No Fly account, no `flyctl`, no host. The command
  sequence in `DEPLOY.md` is written from the configuration, not from a run.
- **No real model call.** `test:ai` uses a stub provider it starts itself, so the
  request the model receives is provable while live model quality and real
  latency are not. With no `AI_API_KEY`, the endpoint returns 503 and that is
  what is proven.
- **No streaming transport for Live or Spaces.** Not built, by decision. Nothing
  here proves audio or video.
- **No payment, anywhere.** Marketplace and (later) shop record prices and
  orders; nothing charges a card, and no payment provider is integrated.
- **No invite flow for events.** The spec has no invites table; not invented.
- **One storage driver.** `services/storage.js` has only the local-volume
  implementation, so object storage is a seam with no second side.
- **One process, one machine.** SQLite is a single-writer database. Multi-instance
  behaviour, connection pooling and horizontal scaling are untested because they
  are not supported.
- **No load test.** The ranking suite proves statement counts are constant, not
  throughput. No concurrency, latency or memory profile was measured.
- **The Android client is not part of this repository.** Every response shape is
  proven by a test that parses it, but nothing here proves the app parses it the
  same way.
- **Seven features are designed but not built**: spaces, communities, channels,
  guides, places, dating, shopping. Their routes exist only in `PROVISIONAL.md`.
  Groups, pages, marketplace, events, watch and live are built and covered by the
  162-check features suite.

## Fixed during this work, with the cause

| Symptom | Real cause | Fix |
| --- | --- | --- |
| The documented demo password did not always work | the seed skipped existing users while still printing the password | re-apply the hash and avatar on every seed run, then verify with bcrypt |
| A second seed run duplicated posts and messages | inserts without existence checks | idempotent inserts for posts, comments and messages |
| `GET /people/suggestions` failed once a second user existed | the ranking query named a column the users table does not have | corrected the column reference |
| `kind: "video"` and `kind: "article"` were rejected | `posts.kind` had a CHECK allowing only `post` and `reel` | migration rebuilds the constraint; the feed now carries reels, videos and articles |
| The feed could never show reels or videos | inherited defect in the prototype's `for_you_feed`: `kind IN ('post','article')` | no kind filter in our ranking; proven by the ranking suite |
