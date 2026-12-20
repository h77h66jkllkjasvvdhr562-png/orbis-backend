'use strict';

const express = require('express');
const bcrypt = require('bcrypt');
const config = require('../config');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const postService = require('../services/posts');
const friends = require('../services/friends');
const search = require('../services/search');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const { notify } = require('../utils/notify');
const mentions = require('../services/mentions');

const router = express.Router();

const selectUser = db.prepare('SELECT * FROM users WHERE id = ?');
const selectByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');

const PROFILE_SQL = `
  SELECT u.*,
    (SELECT COUNT(*) FROM follows f WHERE f.following_id = u.id) AS follower_count,
    (SELECT COUNT(*) FROM follows f WHERE f.follower_id = u.id) AS following_count,
    (SELECT COUNT(*) FROM posts p WHERE p.user_id = u.id AND p.deleted_at IS NULL) AS post_count,
    (SELECT COUNT(*) FROM friend_requests fr
       WHERE fr.status = 'accepted' AND (fr.requester_id = u.id OR fr.addressee_id = u.id)) AS friend_count
  FROM users u
  WHERE u.id = @id
`;

/**
 * Path params may be a user id or a username, so both the app's id-based client
 * and the platform spec's <username> paths work on the same routes.
 */
function resolveUserId(idOrUsername) {
  if (!idOrUsername) return null;
  const byId = selectUser.get(idOrUsername);
  if (byId) return byId.id;
  const byName = selectByUsername.get(idOrUsername);
  return byName ? byName.id : null;
}

function profileFor(idParam, viewerId) {
  const id = resolveUserId(idParam) || idParam;
  const row = db.prepare(PROFILE_SQL).get({ id });
  if (!row) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
  // A block hides the profile from both sides; unblock from GET /blocks.
  if (viewerId && blocks.isBlockedEither(viewerId, id)) {
    throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
  }
  const isMe = viewerId === id;
  const isFollowing =
    viewerId && !isMe
      ? !!db.prepare('SELECT 1 AS x FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, id)
      : false;
  const relationship = friends.relationship(viewerId, id);
  const extra = {
    followerCount: row.follower_count,
    followingCount: row.following_count,
    postCount: row.post_count,
    friendCount: row.friend_count,
    isFollowing,
    isMe,
    relationship, // self | friends | request_sent | request_received | none
    isFriend: relationship === 'friends',
  };
  // Your own profile includes your email/phone; other people's never do.
  return isMe ? serialize.user(row, extra) : serialize.publicUser(row, extra);
}

/**
 * GET /users/search?q=&limit=
 * Matches username or display name, case-insensitive, excluding yourself and
 * people you are already friends with. Each result carries `relationship` so
 * the app knows whether to show "Add friend" or "Request sent".
 */
router.get(
  '/search',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const raw = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (raw.length < 1) {
      throw ApiError.validation('Search needs a query', [{ path: 'q', message: 'is required' }]);
    }
    if (raw.length > 60) {
      throw ApiError.validation('Search query is too long', [{ path: 'q', message: 'max 60 characters' }]);
    }

    const escaped = raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const like = `%${escaped}%`;

    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, u.bio,
                fp.id AS pending_id, fp.requester_id AS pending_requester
         FROM users u
         LEFT JOIN friend_requests fp
           ON fp.status = 'pending'
          AND ((fp.requester_id = @me AND fp.addressee_id = u.id)
            OR (fp.requester_id = u.id AND fp.addressee_id = @me))
         WHERE u.id <> @me
           AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
           AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)
           AND (u.username LIKE @like ESCAPE '\\' OR u.display_name LIKE @like ESCAPE '\\')
           AND NOT EXISTS (
             SELECT 1 FROM friend_requests fa
             WHERE fa.status = 'accepted'
               AND fa.pair_key = CASE WHEN @me < u.id THEN @me || ':' || u.id ELSE u.id || ':' || @me END
           )
         ORDER BY (CASE WHEN u.username = @q COLLATE NOCASE THEN 0 ELSE 1 END), u.username COLLATE NOCASE
         LIMIT @limit`
      )
      .all({ me: req.user.id, q: raw, like, limit });

    res.json({
      query: raw,
      items: rows.map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        avatarUrl: row.avatar_url,
        bio: row.bio,
        relationship: row.pending_id
          ? row.pending_requester === req.user.id
            ? 'request_sent'
            : 'request_received'
          : 'none',
      })),
    });
  })
);

/** GET /users/:id */
router.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: profileFor(req.params.id, req.user.id) });
  })
);

/** GET /users/:idOrUsername - same handler, username accepted. */


/** GET /users/by-username/:username - handy for the app's search box. */
router.get(
  '/by-username/:username',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = selectByUsername.get(req.params.username);
    if (!row) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    res.json({ user: profileFor(row.id, req.user.id) });
  })
);

const patchSchema = s.object({
  displayName: s.optional(s.string({ min: 1, max: 60 })),
  bio: s.optional(s.string({ max: 300, trim: false })),
  avatarUrl: s.optional(s.string({ max: 500 })),
  username: s.optional(s.username()),
  email: s.optional(s.email()),
  phone: s.optional(s.phone()),
  currentPassword: s.optional(s.string({ min: 1, max: 200, trim: false })),
  newPassword: s.optional(s.string({ min: 8, max: 72, trim: false })),
});

/** PATCH /users/:id - the account owner only. */
router.patch(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectUser.get(req.params.id);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    if (target.id !== req.user.id) {
      throw ApiError.forbidden('You can only edit your own profile', 'NOT_PROFILE_OWNER');
    }

    const body = assertValid(patchSchema, req.body || {});
    const updates = {};

    if (body.displayName !== undefined) updates.display_name = body.displayName;
    if (body.bio !== undefined) updates.bio = body.bio;
    if (body.avatarUrl !== undefined) updates.avatar_url = body.avatarUrl || null;

    if (body.username !== undefined && body.username !== target.username) {
      const clash = selectByUsername.get(body.username);
      if (clash && clash.id !== target.id) {
        throw ApiError.conflict('This username is already taken', 'USERNAME_TAKEN');
      }
      updates.username = body.username;
    }

    const sensitiveChange =
      (body.email !== undefined && body.email !== target.email) ||
      (body.phone !== undefined && body.phone !== target.phone) ||
      body.newPassword !== undefined;

    if (sensitiveChange) {
      if (!body.currentPassword) {
        throw ApiError.validation('Changing email, phone or password requires your current password', [
          { path: 'currentPassword', message: 'is required for this change' },
        ]);
      }
      const ok = await bcrypt.compare(body.currentPassword, target.password_hash);
      if (!ok) throw ApiError.unauthorized('Current password is wrong', 'INVALID_CURRENT_PASSWORD');
    }

    if (body.email !== undefined && body.email !== target.email) {
      const clash = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(body.email);
      if (clash && clash.id !== target.id) throw ApiError.conflict('This email is already in use', 'EMAIL_TAKEN');
      updates.email = body.email;
    }

    if (body.phone !== undefined && body.phone !== target.phone) {
      const clash = db.prepare('SELECT id FROM users WHERE phone = ?').get(body.phone);
      if (clash && clash.id !== target.id) throw ApiError.conflict('This phone number is already in use', 'PHONE_TAKEN');
      updates.phone = body.phone;
    }

    if (body.newPassword !== undefined) {
      updates.password_hash = await bcrypt.hash(body.newPassword, config.bcryptRounds);
    }

    if (Object.keys(updates).length === 0) {
      throw ApiError.badRequest('No supported fields to update');
    }

    updates.updated_at = new Date().toISOString();
    const assignments = Object.keys(updates)
      .map((key) => `${key} = @${key}`)
      .join(', ');
    db.prepare(`UPDATE users SET ${assignments} WHERE id = @id`).run({ ...updates, id: target.id });

    if (updates.username || updates.display_name) {
      // Author names are indexed, so keep them in step with the profile.
      search.reindexAuthor(target.id);
    }

    if (updates.password_hash) {
      // Password changed: every other session must sign in again.
      db.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL'
      ).run(new Date().toISOString(), target.id);
    }

    res.json({ user: profileFor(target.id, req.user.id) });
  })
);

/** POST /users/:id/follow - idempotent. */
router.post(
  '/:id/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const targetId = resolveUserId(req.params.id);
    const target = targetId ? selectUser.get(targetId) : null;
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    if (target.id === req.user.id) {
      throw ApiError.badRequest('You cannot follow yourself', [{ path: 'id', message: 'is your own account' }]);
    }
    blocks.assertNotBlocked(req.user.id, target.id, 'You cannot follow this user');

    const info = db
      .prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)')
      .run(req.user.id, target.id, new Date().toISOString());

    if (info.changes > 0) {
      notify({ userId: target.id, actorId: req.user.id, type: 'follow' });
    }

    const followerCount = db
      .prepare('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?')
      .get(target.id).n;

    res.json({ following: true, created: info.changes > 0, targetId: target.id, followerCount });
  })
);

/** DELETE /users/:id/follow - idempotent. */
router.delete(
  '/:id/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const targetId = resolveUserId(req.params.id);
    const target = targetId ? selectUser.get(targetId) : null;
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');

    const info = db
      .prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?')
      .run(req.user.id, target.id);

    const followerCount = db
      .prepare('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?')
      .get(target.id).n;

    res.json({ following: false, removed: info.changes > 0, targetId: target.id, followerCount });
  })
);

/** GET /users/:id/followers */
router.get(
  '/:id/followers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const target = selectUser.get(req.params.id);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    // A block is absolute: the blocked pair does not get each other's graph
    // either. Same answer as a missing user, so a block is not detectable.
    if (blocks.isBlockedEither(req.user.id, target.id)) {
      throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    }

    const bind = { id: target.id, limit: limit + 1, me: req.user.id };
    // A block is absolute: a blocked pair does not appear in each other's lists.
    const blockClause = `AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
       AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)`;
    let cursorClause = '';
    if (cursor) {
      cursorClause = 'AND (f.created_at < @cc OR (f.created_at = @cc AND u.id < @ci))';
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT u.*, f.created_at AS followed_at
         FROM follows f JOIN users u ON u.id = f.follower_id
         WHERE f.following_id = @id ${blockClause} ${cursorClause}
         ORDER BY f.created_at DESC, u.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => serialize.publicUser(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.followed_at, i: last.id }) : null,
    });
  })
);

/** GET /users/:id/following */
router.get(
  '/:id/following',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const target = selectUser.get(req.params.id);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    if (blocks.isBlockedEither(req.user.id, target.id)) {
      throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    }

    const bind = { id: target.id, limit: limit + 1, me: req.user.id };
    // A block is absolute: a blocked pair does not appear in each other's lists.
    const blockClause = `AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
       AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)`;
    let cursorClause = '';
    if (cursor) {
      cursorClause = 'AND (f.created_at < @cc OR (f.created_at = @cc AND u.id < @ci))';
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT u.*, f.created_at AS followed_at
         FROM follows f JOIN users u ON u.id = f.following_id
         WHERE f.follower_id = @id ${blockClause} ${cursorClause}
         ORDER BY f.created_at DESC, u.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => serialize.publicUser(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.followed_at, i: last.id }) : null,
    });
  })
);

/** GET /users/:id/posts */
router.get(
  '/:id/posts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const targetId = resolveUserId(req.params.id);
    const target = targetId ? selectUser.get(targetId) : null;
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    // Same answer as a missing profile: a block should not be distinguishable.
    if (blocks.isBlockedEither(req.user.id, target.id)) {
      throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    }

    const isSelf = target.id === req.user.id;
    const isFriend = friends.areFriends(req.user.id, target.id);
    if (!isSelf && !isFriend && (target.post_visibility || 'public') === 'friends') {
      throw ApiError.forbidden('This account shares posts with friends only', 'POSTS_FRIENDS_ONLY');
    }

    const result = postService.listPosts({
      viewerId: req.user.id,
      conditions: ['p.user_id = @userId'],
      params: { userId: target.id },
      limit,
      cursor,
    });

    res.json({
      items: result.rows.map((row) => serialize.post(row)),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

/** POST /users/:id/block */
router.post(
  '/:id/block',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectUser.get(req.params.id);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');

    const result = blocks.block(req.user.id, target.id);

    res.json({
      blocked: true,
      userId: target.id,
      removedFriendshipAndRequests: result.cancelledRequests,
      removedFollows: result.removedFollows,
    });
  })
);

/** DELETE /users/:id/block - unblocking does not restore the friendship. */
router.delete(
  '/:id/block',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectUser.get(req.params.id);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');

    const removed = blocks.unblock(req.user.id, target.id);
    res.json({ blocked: false, userId: target.id, removed });
  })
);

/** GET /users/me/settings */
router.get(
  '/me/settings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = selectUser.get(req.user.id);
    res.json({
      settings: settings.settingsOf(user),
      notifications: settings.notificationPrefsOf(user),
    });
  })
);

const accountSettingsSchema = s.object({
  postVisibility: s.optional(s.oneOf(['public', 'friends'])),
  friendRequestPolicy: s.optional(s.oneOf(['everyone', 'friends_of_friends', 'nobody'])),
  messagePolicy: s.optional(s.oneOf(['everyone', 'friends', 'nobody'])),
});

/** PATCH /users/me/settings */
router.patch(
  '/me/settings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(accountSettingsSchema, req.body || {});
    if (Object.keys(body).length === 0) {
      throw ApiError.badRequest('No supported settings to update');
    }
    const updated = settings.updateSettings(req.user.id, body);
    res.json({ settings: updated });
  })
);

const notificationPrefsSchema = s.object({
  friendRequest: s.optional(s.boolean()),
  like: s.optional(s.boolean()),
  comment: s.optional(s.boolean()),
  muteAll: s.optional(s.boolean()),
});

/** PATCH /users/me/settings/notifications */
router.patch(
  '/me/settings/notifications',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(notificationPrefsSchema, req.body || {});
    if (Object.keys(body).length === 0) {
      throw ApiError.badRequest('No supported preferences to update');
    }
    const updated = settings.updateNotificationPrefs(req.user.id, body);
    res.json({ notifications: updated });
  })
);

/** GET /me/mentions - the same list for the signed-in person. */
router.get(
  '/me/mentions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cursor = req.query.cursor ? decodeCursor(req.query.cursor) : null;
    const limit = parseLimit(req.query.limit);
    const result = mentions.forUser(req.user.id, { before: cursor ? cursor.c : null, limit });
    res.json({
      items: result.items,
      nextCursor: result.nextCursor ? encodeCursor({ c: result.nextCursor }) : null,
    });
  })
);

/**
 * GET /users/:username/mentions
 *
 * Every post and comment that mentioned this person, newest first, same cursor
 * shape as the other lists. Only the person themselves can read their own
 * mentions: the list is a record of who addressed them, and handing it to anyone
 * else would leak conversations they were not part of.
 */
router.get(
  '/:username/mentions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectByUsername.get(req.params.username);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    if (target.id !== req.user.id) {
      throw ApiError.forbidden('You can only read your own mentions', 'NOT_YOUR_MENTIONS');
    }
    const cursor = req.query.cursor ? decodeCursor(req.query.cursor) : null;
    const limit = parseLimit(req.query.limit);
    const result = mentions.forUser(target.id, { before: cursor ? cursor.c : null, limit });
    res.json({
      items: result.items,
      nextCursor: result.nextCursor ? encodeCursor({ c: result.nextCursor }) : null,
    });
  })
);

module.exports = router;
