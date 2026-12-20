#!/usr/bin/env bash
# Boot script for a free host.
#
# The free instance has no disk that survives a restart, so the database is
# restored from the backup bucket before the server opens it, and every
# committed transaction is shipped back to that bucket while it runs.
#
# Nothing here is needed in development: `npm start` still works on its own,
# and with no BACKUP_BUCKET set this script just runs the server.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_PATH="${DB_PATH:-data/orbis.db}"
UPLOAD_DIR="${UPLOAD_DIR:-uploads}"

# Litestream needs an absolute path; the server accepts either.
case "$DB_PATH" in
  /*) ;;
  *) DB_PATH="$PWD/$DB_PATH" ;;
esac
export DB_PATH
export UPLOAD_DIR

mkdir -p "$(dirname "$DB_PATH")" "$UPLOAD_DIR"

if [ -n "${BACKUP_ENDPOINT:-}" ]; then
  # Backblaze shows the endpoint without a scheme; both Litestream and the
  # media driver want a URL.
  case "$BACKUP_ENDPOINT" in
    http://* | https://*) ;;
    *) BACKUP_ENDPOINT="https://${BACKUP_ENDPOINT}" ;;
  esac
  export BACKUP_ENDPOINT
  # s3.us-west-004.backblazeb2.com -> us-west-004. Saves one value to paste.
  if [ -z "${BACKUP_REGION:-}" ]; then
    BACKUP_REGION="$(printf '%s' "$BACKUP_ENDPOINT" | sed -n 's#^https\?://s3\.\([a-z0-9-]*\)\.backblazeb2\.com.*#\1#p')"
  fi
  export BACKUP_REGION="${BACKUP_REGION:-us-east-1}"
fi

# One bucket can hold both the database backup and the uploaded media, so the
# photos survive a restart too. Only fills in what was left empty.
if [ -n "${BACKUP_BUCKET:-}" ] && [ -z "${STORAGE_DRIVER:-}" ]; then
  export STORAGE_DRIVER=bucket
  export MEDIA_BUCKET="${MEDIA_BUCKET:-$BACKUP_BUCKET}"
  export MEDIA_BUCKET_ENDPOINT="${MEDIA_BUCKET_ENDPOINT:-${BACKUP_ENDPOINT:-}}"
  export MEDIA_BUCKET_REGION="${MEDIA_BUCKET_REGION:-${BACKUP_REGION:-us-east-1}}"
  export MEDIA_BUCKET_KEY="${MEDIA_BUCKET_KEY:-${BACKUP_KEY_ID:-}}"
  export MEDIA_BUCKET_SECRET="${MEDIA_BUCKET_SECRET:-${BACKUP_APP_KEY:-}}"
  echo "[start] uploads go to bucket ${MEDIA_BUCKET} as well as the database"
fi

if [ -z "${BACKUP_BUCKET:-}" ]; then
  echo "[start] BACKUP_BUCKET is empty: the database lives only on this instance's disk and is lost when it restarts"
  exec node src/server.js
fi

if [ ! -x ./bin/litestream ]; then
  echo "[start] FATAL: ./bin/litestream is missing; the build step deploy/fetch-litestream.mjs did not run" >&2
  exit 1
fi

echo "[start] replicating ${DB_PATH} to s3://${BACKUP_BUCKET}/orbis (${BACKUP_ENDPOINT}, ${BACKUP_REGION})"

# The disk is empty on every free-host boot, so the database has to come back
# from the bucket before the server opens it. Three tries rides out a blip; if
# the bucket still cannot be read the process stops, because starting with an
# empty database while a backup exists is how a backup gets overwritten.
if [ ! -f "$DB_PATH" ]; then
  attempt=1
  while :; do
    if ./bin/litestream restore -config deploy/litestream.yml -if-replica-exists "$DB_PATH"; then
      break
    fi
    if [ "$attempt" -ge 3 ]; then
      echo "[start] FATAL: the backup bucket could not be read after 3 tries. Check BACKUP_BUCKET, BACKUP_ENDPOINT, BACKUP_KEY_ID and BACKUP_APP_KEY. Refusing to start with an empty database while a backup may exist." >&2
      exit 1
    fi
    echo "[start] restore attempt ${attempt} failed, retrying in 5s" >&2
    attempt=$((attempt + 1))
    sleep 5
  done
fi

exec ./bin/litestream replicate -config deploy/litestream.yml -exec "node src/server.js"
