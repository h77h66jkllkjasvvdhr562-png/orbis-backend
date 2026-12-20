'use strict';

const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');

const config = require('../config');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid, USERNAME_RE } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimit');
const tokens = require('../services/tokens');
const settings = require('../services/settings');
const serialize = require('../utils/serialize');

const router = express.Router();

// A fixed hash so a login for an unknown account still costs one bcrypt compare.
const DUMMY_HASH = bcrypt.hashSync('orbis-dummy-password-for-timing', config.bcryptRounds);

const selectById = db.prepare('SELECT * FROM users WHERE id = ?');
const selectByEmail = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE');
const selectByPhone = db.prepare('SELECT * FROM users WHERE phone = ?');
const selectByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');
const insertUser = db.prepare(`
  INSERT INTO users (id, username, email, phone, password_hash, display_name, bio, avatar_url, created_at, updated_at)
  VALUES (@id, @username, @email, @phone, @password_hash, @display_name, @bio, @avatar_url, @created_at, @updated_at)
`);

function baseUsername(source) {
  const cleaned = String(source || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.]/g, '')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 24);
  return cleaned.length >= 3 ? cleaned : `user${crypto.randomInt(1000, 9999)}`;
}

function uniqueUsername(base) {
  let candidate = base.slice(0, 30);
  if (candidate.length < 3) candidate = `user${crypto.randomInt(1000, 9999)}`;
  let attempt = 0;
  while (selectByUsername.get(candidate) && attempt < 25) {
    attempt += 1;
    const suffix = String(crypto.randomInt(10, 9999));
    candidate = `${base.slice(0, 30 - suffix.length)}${suffix}`;
  }
  return USERNAME_RE.test(candidate) ? candidate : `user${crypto.randomInt(100000, 999999)}`;
}

function sessionPayload(user, session) {
  return {
    user: serialize.user(user),
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    tokenType: session.tokenType || 'Bearer',
    expiresIn: session.expiresIn,
    refreshExpiresAt: session.refreshExpiresAt,
  };
}

const registerSchema = s.object({
  email: s.optional(s.email()),
  phone: s.optional(s.phone()),
  username: s.optional(s.username()),
  password: s.string({ min: 8, max: 72, trim: false }),
  displayName: s.optional(s.string({ min: 1, max: 60 })),
});

/** POST /auth/register */
router.post(
  '/register',
  authLimiter,
  asyncHandler(async (req, res) => {
    const body = assertValid(registerSchema, req.body || {});

    if (!body.email && !body.phone) {
      throw ApiError.validation('Validation failed', [
        { path: 'email', message: 'provide an email or a phone number' },
      ]);
    }
    if (body.email && selectByEmail.get(body.email)) {
      throw ApiError.conflict('An account with this email already exists', 'EMAIL_TAKEN');
    }
    if (body.phone && selectByPhone.get(body.phone)) {
      throw ApiError.conflict('An account with this phone number already exists', 'PHONE_TAKEN');
    }
    if (body.username && selectByUsername.get(body.username)) {
      throw ApiError.conflict('This username is already taken', 'USERNAME_TAKEN');
    }

    const username = body.username || uniqueUsername(baseUsername(body.email ? body.email.split('@')[0] : body.phone));
    const passwordHash = await bcrypt.hash(body.password, config.bcryptRounds);
    const now = new Date().toISOString();

    const user = {
      id: crypto.randomUUID(),
      username,
      email: body.email || null,
      phone: body.phone || null,
      password_hash: passwordHash,
      display_name: body.displayName || username,
      bio: '',
      avatar_url: null,
      created_at: now,
      updated_at: now,
    };

    insertUser.run(user);

    const session = tokens.issueSession(user, req.get('user-agent'));
    const stored = selectById.get(user.id);

    res.status(201).json(sessionPayload(stored, session));
  })
);

const loginSchema = s.object({
  identifier: s.optional(s.string({ min: 1, max: 254 })),
  email: s.optional(s.email()),
  phone: s.optional(s.phone()),
  username: s.optional(s.string({ min: 1, max: 60 })),
  password: s.string({ min: 1, max: 200, trim: false }),
});

function findUserForLogin(body) {
  if (body.email) return selectByEmail.get(body.email);
  if (body.phone) return selectByPhone.get(body.phone);
  if (body.username) return selectByUsername.get(body.username);

  const identifier = body.identifier;
  if (identifier.includes('@')) return selectByEmail.get(identifier.toLowerCase());
  if (/^\+?[0-9][0-9\s()-]{5,}$/.test(identifier)) {
    return selectByPhone.get(identifier.replace(/[\s()-]/g, ''));
  }
  return selectByUsername.get(identifier);
}

/** POST /auth/login */
router.post(
  '/login',
  authLimiter,
  asyncHandler(async (req, res) => {
    const body = assertValid(loginSchema, req.body || {});
    if (!body.identifier && !body.email && !body.phone && !body.username) {
      throw ApiError.validation('Validation failed', [
        { path: 'identifier', message: 'provide identifier (email, phone or username)' },
      ]);
    }

    const user = findUserForLogin(body);
    const ok = await bcrypt.compare(body.password, user ? user.password_hash : DUMMY_HASH);

    if (!user || !ok) {
      throw ApiError.unauthorized('Wrong credentials', 'INVALID_CREDENTIALS');
    }

    const session = tokens.issueSession(user, req.get('user-agent'));
    res.json(sessionPayload(user, session));
  })
);

const refreshSchema = s.object({ refreshToken: s.string({ min: 10, max: 500 }) });

/** POST /auth/refresh - rotates the refresh token. */
router.post(
  '/refresh',
  authLimiter,
  asyncHandler(async (req, res) => {
    const body = assertValid(refreshSchema, req.body || {});
    const result = tokens.rotateRefreshToken(body.refreshToken, req.get('user-agent'));
    res.json({
      user: serialize.user(result.user),
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tokenType: 'Bearer',
      expiresIn: result.expiresIn,
    });
  })
);

const logoutSchema = s.object({
  refreshToken: s.optional(s.string({ min: 10, max: 500 })),
  allDevices: s.optional(s.boolean()),
});

/** POST /auth/logout */
router.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(logoutSchema, req.body || {});

    if (body.allDevices === true || !body.refreshToken) {
      const revoked = tokens.revokeAllSessions(req.user.id);
      return res.json({ loggedOut: true, scope: 'all_devices', revokedSessions: revoked });
    }

    const revoked = tokens.revokeRefreshToken(body.refreshToken, req.user.id);
    if (!revoked) {
      throw ApiError.badRequest('That refresh token does not belong to this account', [
        { path: 'refreshToken', message: 'is not a valid token for the current user' },
      ]);
    }
    return res.json({ loggedOut: true, scope: 'this_device', revokedSessions: 1 });
  })
);

/** GET /auth/me */
router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const counts = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM posts WHERE user_id = @id AND deleted_at IS NULL) AS postCount,
           (SELECT COUNT(*) FROM follows WHERE following_id = @id) AS followerCount,
           (SELECT COUNT(*) FROM follows WHERE follower_id = @id) AS followingCount,
           (SELECT COUNT(*) FROM friend_requests WHERE status = 'accepted' AND (requester_id = @id OR addressee_id = @id)) AS friendCount`
      )
      .get({ id: req.user.id });

    const fresh = selectById.get(req.user.id);
    res.json({
      user: serialize.user(fresh, { ...counts, isMe: true }),
      settings: settings.settingsOf(fresh),
      notificationPreferences: settings.notificationPrefsOf(fresh),
    });
  })
);

const passwordSchema = s.object({
  currentPassword: s.string({ min: 1, max: 200, trim: false }),
  newPassword: s.string({ min: 8, max: 72, trim: false }),
});

/**
 * PATCH /auth/password
 * Verifies the current password, rehashes the new one, revokes every existing
 * session, and hands back a fresh pair so the caller stays signed in while every
 * other device is logged out.
 */
router.patch(
  '/password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(passwordSchema, req.body || {});

    if (body.currentPassword === body.newPassword) {
      throw ApiError.validation('The new password must be different from the current one', [
        { path: 'newPassword', message: 'must differ from currentPassword' },
      ]);
    }

    const user = selectById.get(req.user.id);
    const ok = await bcrypt.compare(body.currentPassword, user.password_hash);
    if (!ok) {
      throw ApiError.unauthorized('Current password is wrong', 'INVALID_CURRENT_PASSWORD');
    }

    const passwordHash = await bcrypt.hash(body.newPassword, config.bcryptRounds);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      passwordHash,
      new Date().toISOString(),
      user.id
    );

    // Every old refresh token dies, including the one this client was using;
    // a brand new pair is returned so this device stays signed in.
    const revokedSessions = tokens.revokeAllSessions(user.id);
    const session = tokens.issueSession(user, req.get('user-agent'));

    res.json({
      changed: true,
      revokedSessions,
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      tokenType: 'Bearer',
      expiresIn: session.expiresIn,
      refreshExpiresAt: session.refreshExpiresAt,
    });
  })
);

module.exports = router;
