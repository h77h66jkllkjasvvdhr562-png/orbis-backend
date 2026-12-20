# Orbis backend - production image
# Multi-stage: native modules (better-sqlite3, bcrypt) are built once with the
# toolchain present, then only the finished node_modules ship in the final image.

FROM node:20-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:20-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    DB_PATH=/app/data/orbis.db \
    UPLOAD_DIR=/app/data/uploads
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY assets ./assets
COPY API.md README.md ./

# The platform mounts the volume root-owned, so the server runs as root: it has
# to write its SQLite file and its uploads into that mount. Uploads live under
# /app/data too, so they sit on the volume next to the database.
RUN mkdir -p /app/data/uploads

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
