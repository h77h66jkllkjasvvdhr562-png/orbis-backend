# Orbis backend - container image.
#
# Built by Railway (free plan, no card) and by anything else that takes a
# Dockerfile. The app listens on $PORT, which the platform injects.
#
# Two stages: the native modules (better-sqlite3, bcrypt) and the Litestream
# binary are built and fetched once, then only the finished files ship.
#
# It runs as root on purpose: a platform volume is mounted root-owned, and the
# server has to write its SQLite file and its uploads into that mount.

FROM node:22-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Downloads Litestream, verifies its published SHA-256, installs it to ./bin
COPY deploy ./deploy
RUN node deploy/fetch-litestream.mjs

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    DB_PATH=/app/data/orbis.db \
    UPLOAD_DIR=/app/data/uploads
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/bin ./bin
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY assets ./assets
COPY deploy ./deploy

# /app/data is where a platform volume gets mounted. Everything the service must
# keep lives there: the database and the uploads.
RUN mkdir -p /app/data/uploads

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bash", "deploy/start.sh"]
