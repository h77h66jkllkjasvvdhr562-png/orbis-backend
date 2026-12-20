# Pushing this tree to a new GitHub repository

The repository does not exist yet. `deploy/deploy-to-render.sh` does everything
below and the Render half too, in one command:

```bash
GITHUB_TOKEN='...' RENDER_API_KEY='...' GITHUB_USER='his-github-username' \
  bash deploy/deploy-to-render.sh
```

Add `BACKUP_BUCKET=... BACKUP_ENDPOINT=... BACKUP_KEY_ID=... BACKUP_APP_KEY=...`
to that line for rung 2. The rest of this page is the same work written out by
hand, for when something needs to be seen or fixed step by step.

## What goes in

```
orbis-backend/
  package.json  package-lock.json   the app and its exact dependency tree
  src/                              the server and the worker
  scripts/                          seed, reindex, doc checks
  assets/                           demo avatars and the demo reel
  deploy/                           start.sh, litestream.yml, fetch-litestream.mjs, preflight.mjs
  .githooks/pre-commit              runs the preflight on every commit
  .gitignore                        the list of things that may never go in
  .node-version                     pins Node 22
  .env.example                      template with empty values only
  render.yaml                       the Render Blueprint
  README.md  API.md  DEPLOY.md  ... the existing docs
```

## What must never go in

| Path | Why |
| --- | --- |
| `.env`, `.env.local`, any `.env.*` except `.env.example` | real values |
| `data/`, `*.db`, `*.db-wal`, `*.db-shm` | the database and its write-ahead log |
| `.*-litestream/` | Litestream's local bookkeeping |
| `uploads/` | user media |
| `node_modules/` | installed dependencies, rebuilt on the host |
| `bin/litestream` | the 55 MB binary, fetched at build time |
| `*.pem`, `*.key`, `id_rsa`, `id_ed25519` | keys |
| `*.log` | machine noise |

Three guards, in order of strength:

1. `.gitignore` lists all of it, so `git add -A` cannot pick any of it up by accident.
2. `deploy/preflight.mjs` reads exactly the files git would push and exits 1 on a database, a dependency folder, a private key, or a value that looks like a real token. It also catches the case where someone force-added an ignored file.
3. `.githooks/pre-commit` runs that preflight on every commit, after `git config core.hooksPath .githooks`.

## The commands

```bash
# 0. The token comes from the vault into the environment. Never echo it, never
#    put it in a file, never put it on a command line.
export GITHUB_TOKEN='...'
export GITHUB_USER='his-github-username'

# 1. Create the empty repository (classic token with the repo scope).
curl -sS -X POST https://api.github.com/user/repos \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -d '{"name":"orbis-backend","private":false,"auto_init":false}' \
  | jq -r '.full_name, .html_url'

# 2. In the tree, make the first commit.
cd orbis-backend
git init -b main
git config core.hooksPath .githooks
git add -A
node deploy/preflight.mjs          # must print "no database, no dependencies, no secrets"
git commit -m "Orbis backend: free-host deploy"

# 3. Push, with the token kept out of the command line and out of the remote URL.
git remote add origin "https://github.com/${GITHUB_USER}/orbis-backend.git"
git -c credential.helper='!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f' \
  push -u origin main

# 4. Check what actually landed.
git ls-files | wc -l
git ls-files | grep -E '(^|/)\.env$|\.db$|node_modules/|^data/|^uploads/' && echo "LEAK: remove it" || echo "clean"
```

## Notes

- If the push asks for a username and a password, the username is `x-access-token` and the password is the token.
- **Public, not private.** Render reads a public repository URL with no OAuth step, which is what keeps the whole deploy inside the API. A private repository would need Render's GitHub app installed through a browser tap, and the API call would then depend on that connection.
- If the repository already exists and is empty, skip step 1 and keep the rest.
- If `gh` is installed, steps 1 and 3 collapse to `GH_TOKEN="$GITHUB_TOKEN" gh repo create orbis-backend --public --source=. --remote=origin --push`.
- **Hooks can be switched off by the environment.** This sandbox runs git with `core.hooksPath=/dev/null` at command-line priority, so a hook there silently does nothing. Check with `git config --get core.hooksPath`; if it prints `/dev/null`, the explicit `node deploy/preflight.mjs` in step 2 is the guard, and `.gitignore` is the one before it.
- The token only needs `repo` scope (classic). A fine-grained token also needs Administration write to create the repository, which is why the classic one is simpler.
