'use strict';

/**
 * Central configuration. Every value comes from the environment with a
 * sensible default so the server can start with zero setup in development.
 */

const path = require('path');

require('dotenv').config();

const ROOT = path.join(__dirname, '..');

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function bool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function resolvePath(value, fallback) {
  const raw = value && String(value).trim() ? String(value).trim() : fallback;
  return path.isAbsolute(raw) ? raw : path.join(ROOT, raw);
}

const NODE_ENV = process.env.NODE_ENV || 'development';
const isProduction = NODE_ENV === 'production';

const DEFAULT_SECRET = 'dev-only-insecure-access-secret-change-me-please';
const accessSecret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET || '';

if (isProduction && (!accessSecret || accessSecret.length < 32 || accessSecret === DEFAULT_SECRET)) {
  // Refuse to run production with a guessable signing key.
  console.error(
    '[orbis] FATAL: JWT_ACCESS_SECRET must be set to a random string of at least 32 characters when NODE_ENV=production.'
  );
  process.exit(1);
}

const corsOrigin = (process.env.CORS_ORIGIN || '*').trim();

const config = {
  env: NODE_ENV,
  isProduction,
  port: num(process.env.PORT, 4000),
  dbPath: resolvePath(process.env.DB_PATH, 'data/orbis.db'),
  uploadDir: resolvePath(process.env.UPLOAD_DIR, 'uploads'),
  maxUploadBytes: num(process.env.MAX_UPLOAD_MB, 10) * 1024 * 1024,

  jwt: {
    secret: accessSecret || DEFAULT_SECRET,
    accessTtlSeconds: num(process.env.ACCESS_TOKEN_TTL_SECONDS, 900),
    refreshTtlDays: num(process.env.REFRESH_TOKEN_TTL_DAYS, 30),
    issuer: 'orbis',
  },

  bcryptRounds: 12,

  // Per-user cap on outgoing friend requests inside a rolling hour.
  friendRequestsPerHour: num(process.env.FRIEND_REQUESTS_PER_HOUR, 20),

  cors: {
    origin:
      corsOrigin === '*'
        ? '*'
        : corsOrigin
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
  },

  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),

  rateLimit: {
    authWindowMs: num(process.env.AUTH_RATE_LIMIT_WINDOW_MINUTES, 15) * 60 * 1000,
    authMax: num(process.env.AUTH_RATE_LIMIT_MAX, 20),
    apiWindowMs: num(process.env.API_RATE_LIMIT_WINDOW_MINUTES, 15) * 60 * 1000,
    apiMax: num(process.env.API_RATE_LIMIT_MAX, 600),
  },

  search: {
    // auto = use FTS5 when this SQLite build has it; like = force the fallback.
    engine: (process.env.SEARCH_ENGINE || 'auto').trim().toLowerCase(),
  },

  storage: {
    // Which driver in services/storage.js stores uploads: "local" (the volume
    // at UPLOAD_DIR) or "bucket" (any S3-compatible object store).
    driver: (process.env.STORAGE_DRIVER || 'local').trim().toLowerCase(),
    bucket: {
      name: (process.env.MEDIA_BUCKET || '').trim(),
      endpoint: (process.env.MEDIA_BUCKET_ENDPOINT || '').trim().replace(/\/+$/, ''),
      region: (process.env.MEDIA_BUCKET_REGION || 'auto').trim(),
      accessKey: (process.env.MEDIA_BUCKET_KEY || '').trim(),
      secretKey: (process.env.MEDIA_BUCKET_SECRET || '').trim(),
      // R2, MinIO and most S3-compatible stores want path-style addressing.
      pathStyle: (process.env.MEDIA_BUCKET_PATH_STYLE || 'true').trim() !== 'false',
    },
  },

  ai: {
    // Which driver in services/aiProvider.js talks to the model.
    provider: (process.env.AI_PROVIDER || 'openai-compatible').trim(),
    apiKey: (process.env.AI_API_KEY || '').trim(),
    baseUrl: (process.env.AI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, ''),
    model: (process.env.AI_MODEL || 'gpt-4o-mini').trim(),
    timeoutMs: num(process.env.AI_TIMEOUT_MS, 30000),
  },

  allowedMimeTypes: [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'video/mp4',
    'video/quicktime',
    'video/webm',
  ],
};

config.ai.enabled = config.ai.apiKey.length > 0;
config.pagination = { defaultLimit: 20, maxLimit: 50 };

module.exports = config;
module.exports.bool = bool;
