'use strict';

/**
 * Discovery: close friends (the Instagram layer on top of follows) and people
 * suggestions (mutual connections, the Facebook layer). Spec routes 8 and 9 in
 * CONTRACT.md.
 */

const express = require('express');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth } = require('../middleware/auth');
const { parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const blocks = require('../services/blocks');
const { notify } = require('../utils/notify');

const router = express.Router();

const selectByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');

/** POST /close-friends/:username - idempotent. */
router.post(
  '/close-friends/:username',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectByUsername.get(req.params.username);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    if (target.id === req.user.id) {
      throw ApiError.badRequest('You cannot add yourself as a close friend', [
        { path: 'username', message: 'is your own account' },
      ]);
    }
    blocks.assertNotBlocked(req.user.id, target.id, 'You cannot add this user as a close friend');

    const info = db
      .prepare('INSERT OR IGNORE INTO close_friends (owner_id, friend_id, created_at) VALUES (?, ?, ?)')
      .run(req.user.id, target.id, new Date().toISOString());

    res.json({
      closeFriend: true,
      created: info.changes > 0,
      user: serialize.publicUser(target),
    });
  })
);

/**
 * GET /people/suggestions - people you may know: accounts followed by the people
 * you follow, that you do not already follow. One aggregate query, no per-row
 * lookups, and blocked accounts are excluded.
 */
router.get(
  '/people/suggestions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);

    const rows = db
      .prepare(
        `SELECT u.*, COUNT(DISTINCT f1.following_id) AS mutual_count
         FROM follows f1
         JOIN follows f2 ON f1.following_id = f2.follower_id
         JOIN users u ON u.id = f2.following_id
         WHERE f1.follower_id = @me
           AND f2.following_id <> @me
           AND f2.following_id NOT IN (SELECT following_id FROM follows WHERE follower_id = @me)
           AND f2.following_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
           AND f2.following_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)
         GROUP BY f2.following_id
         ORDER BY mutual_count DESC, u.username ASC
         LIMIT @limit`
      )
      .all({ me: req.user.id, limit });

    res.json({
      items: rows.map((row) => serialize.publicUser(row, { mutualConnections: row.mutual_count })),
      reason: 'followed by people you follow',
    });
  })
);

module.exports = router;
