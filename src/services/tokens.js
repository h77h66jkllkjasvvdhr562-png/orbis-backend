'use strict';

/**
 * JWT access tokens + opaque refresh tokens with rotation and reuse detection.
 *
 * Refresh tokens are random 48-byte strings. Only their SHA-256 hash is stored,
 * so a database leak does not hand out sessions. Each login starts a token
 * "family"; rotating a token revokes the old one and links it to its
 * replacement. Presenting an already-rotated token revokes the whole family
 * (that is the signature of a stolen token being replayed).
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const { ApiError } = require('../utils/errors');

function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, type: 'access' },
    config.jwt.secret,
    {
      algorithm: 'HS256',
      expiresIn: config.jwt.accessTtlSeconds,
      issuer: config.jwt.issuer,
    }
  );
}

function verifyAccessToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.jwt.secret, {
      algorithms: ['HS256'],
      issuer: config.jwt.issuer,
    });
  } catch (err) {
    if (err && err.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Access token expired', 'TOKEN_EXPIRED');
    }
    throw ApiError.unauthorized('Invalid access token', 'INVALID_TOKEN');
  }
  if (!payload || payload.type !== 'access' || typeof payload.sub !== 'string') {
    throw ApiError.unauthorized('Invalid access token', 'INVALID_TOKEN');
  }
  return payload;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

const insertRefresh = db.prepare(`
  INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, created_at, user_agent)
  VALUES (@id, @user_id, @token_hash, @family_id, @expires_at, @created_at, @user_agent)
`);
const selectByHash = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?');
const revokeOne = db.prepare('UPDATE refresh_tokens SET revoked_at = ?, replaced_by = ? WHERE id = ?');
const revokeFamily = db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL');
const revokeAllForUser = db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL');

function createRefreshToken(userId, { familyId = crypto.randomUUID(), userAgent = null } = {}) {
  const token = crypto.randomBytes(48).toString('base64url');
  const id = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000).toISOString();

  insertRefresh.run({
    id,
    user_id: userId,
    token_hash: hashToken(token),
    family_id: familyId,
    expires_at: expiresAt,
    created_at: now.toISOString(),
    user_agent: userAgent ? String(userAgent).slice(0, 255) : null,
  });

  return { id, token, familyId, expiresAt };
}

/** Issue a fresh session (login / register). */
function issueSession(user, userAgent) {
  const refresh = createRefreshToken(user.id, { userAgent });
  return {
    accessToken: signAccessToken(user),
    refreshToken: refresh.token,
    tokenType: 'Bearer',
    expiresIn: config.jwt.accessTtlSeconds,
    refreshExpiresAt: refresh.expiresAt,
  };
}

/**
 * Exchange a refresh token for a new pair. Detects replay of a rotated token.
 * @returns {{user: object, accessToken: string, refreshToken: string, expiresIn: number}}
 */
function rotateRefreshToken(presentedToken, userAgent) {
  const row = selectByHash.get(hashToken(presentedToken));
  if (!row) {
    throw ApiError.unauthorized('Refresh token is not valid', 'INVALID_REFRESH_TOKEN');
  }

  const now = new Date();

  if (row.revoked_at) {
    // Replay of an already-rotated (or logged out) token: kill the family.
    revokeFamily.run(now.toISOString(), row.family_id);
    throw ApiError.unauthorized(
      'Refresh token was already used. All sessions in this family have been revoked; sign in again.',
      'REFRESH_TOKEN_REUSED'
    );
  }

  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    revokeOne.run(now.toISOString(), null, row.id);
    throw ApiError.unauthorized('Refresh token expired; sign in again', 'REFRESH_TOKEN_EXPIRED');
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user) {
    throw ApiError.unauthorized('Account no longer exists', 'ACCOUNT_NOT_FOUND');
  }

  const next = createRefreshToken(user.id, { familyId: row.family_id, userAgent });
  revokeOne.run(now.toISOString(), next.id, row.id);

  return {
    user,
    accessToken: signAccessToken(user),
    refreshToken: next.token,
    expiresIn: config.jwt.accessTtlSeconds,
  };
}

function revokeRefreshToken(presentedToken, userId) {
  const row = selectByHash.get(hashToken(presentedToken));
  if (!row) return false;
  if (userId && row.user_id !== userId) return false;
  if (!row.revoked_at) revokeOne.run(new Date().toISOString(), null, row.id);
  return true;
}

function revokeAllSessions(userId) {
  const info = revokeAllForUser.run(new Date().toISOString(), userId);
  return info.changes;
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  issueSession,
  createRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
  revokeAllSessions,
  hashToken,
};
