# Orbis: free deploy kit (file index)

Everything here goes into the root of the `orbis-backend` repository.

```
render.yaml                     Render Blueprint (free plan, no card)
.node-version                   pins Node 22
.gitignore                      what may never be pushed
.githooks/pre-commit            runs the preflight before every commit
deploy/start.sh                 boot: restore the database, then run the server
deploy/litestream.yml           replication config, values from env vars
deploy/fetch-litestream.mjs     build step: fetch + verify the Litestream binary
deploy/preflight.mjs            refuses a commit with a database, deps or a secret
deploy/deploy-to-render.sh      creates the repo, pushes, creates the service, waits, checks /health
.env.example                    adds the BACKUP_* block to the existing file
DEPLOY-FREE.md                  why this host, why Litestream, what was tested
SECRETS.md                      every variable, and what breaks without it
PUSH.md                         exact commands to create the repo and push
RENDER-API.md                   creating the service with an API key, no dashboard
PHONE-GUIDE.md                  the numbered guide for a phone
PHONE-GUIDE-AR.md               the same guide in Egyptian Arabic
```

Nothing under `src/` changes. `npm start` still runs the server locally with no
bucket and no Litestream.

Order of work:

1. Copy these files into the repository root.
2. With the GitHub token and the Render API key in the environment, run
   `bash deploy/deploy-to-render.sh`. That is the whole deploy: repository,
   push, service, deploy, health check. Add the four `BACKUP_*` values to the
   environment for rung 2; leave them out for rung 1.
3. `PUSH.md` and `RENDER-API.md` are the same two halves written out by hand,
   for when the script needs to be understood or debugged rather than run.
