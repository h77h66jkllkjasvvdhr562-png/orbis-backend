'use strict';

/**
 * Dating - PROVISIONAL.
 *
 * Designed from the `dating_likes` table and the `looking_for` column the spec
 * puts on users. The spec file gives no behaviour, so this is deliberately the
 * smallest loop that is honest: say what you are looking for, see candidates who
 * are looking for you, like someone, and a like becomes a match only when it is
 * mutual. Nothing here invents a profile, a swipe limit or a ranking score.
 *
 * Two rules carried over from the rest of the server:
 * - a block removes a person from candidates in both directions;
 * - a match is only reported to the two people in it, and a like is never
 *   revealed to the person who did not give it.
 */

const express = require('express');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { parseLimit } = require('../utils/pagination');
const blocks = require('../services/blocks');
const { notify } = require('../utils/notify');

const router = express.Router();

const LOOKING_FOR = ['men', 'women', 'any', ''];

const selectUser = db.prepare('SELECT id, username, display_name, avatar_url, looking_for FROM users WHERE id = ?');
const selectByHandle = db.prepare(
  'SELECT id, username, display_name, avatar_url, looking_for FROM users WHERE username = ? COLLATE NOCASE'
);
const hasLike = db.prepare('SELECT 1 AS ok FROM dating_likes WHERE from_id = ? AND to_id = ?');

function publicProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    lookingFor: row.looking_for || '',
  };
}

/** A candidate must be someone this viewer could actually be shown. */
function blockedEitherWay(a, b) {
  return Boolean(
    db.prepare('SELECT 1 AS ok FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)').get(a, b, b, a)
  );
}

/** GET /dating/profile */
router.get(
  '/dating/profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = selectUser.get(req.user.id);
    res.json({ profile: { lookingFor: me.looking_for || '', options: LOOKING_FOR.filter(Boolean) } });
  })
);

/** PATCH /dating/profile - what you are looking for, and nothing else. */
router.patch(
  '/dating/profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(s.object({ lookingFor: s.oneOf(LOOKING_FOR) }), req.body || {});
    db.prepare('UPDATE users SET looking_for = ? WHERE id = ?').run(body.lookingFor, req.user.id);
    res.json({ profile: { lookingFor: body.lookingFor, options: LOOKING_FOR.filter(Boolean) } });
  })
);

/**
 * GET /dating/candidates?limit=
 *
 * People who are looking for someone like you and whom you have not liked yet.
 * `any` matches everyone; otherwise the match has to be mutual in intent.
 */
router.get(
  '/dating/candidates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const me = selectUser.get(req.user.id);
    const myPreference = me.looking_for || 'any';

    const rows = db
      .prepare(
        `SELECT id, username, display_name, avatar_url, looking_for
           FROM users u
          WHERE u.id <> @me
            AND COALESCE(u.looking_for, '') <> ''
            AND (@myPref = 'any' OR u.looking_for = @myPref OR u.looking_for = 'any')
            AND u.id NOT IN (SELECT to_id FROM dating_likes WHERE from_id = @me)
            AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
            AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)
          ORDER BY u.created_at DESC
          LIMIT @limit`
      )
      .all({ me: req.user.id, myPref: myPreference, limit });

    res.json({ items: rows.map(publicProfile), limit });
  })
);

/** POST /dating/likes/:userId - a mutual like is a match. */
router.post(
  '/dating/likes/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectUser.get(req.params.userId) || selectByHandle.get(req.params.userId);
    if (!target) throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
    if (target.id === req.user.id) {
      throw ApiError.validation('You cannot like yourself', [{ path: 'userId', message: 'is you' }]);
    }
    if (blockedEitherWay(req.user.id, target.id)) {
      throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
    }

    db.prepare('INSERT OR IGNORE INTO dating_likes (from_id, to_id, created_at) VALUES (?, ?, ?)').run(
      req.user.id,
      target.id,
      new Date().toISOString()
    );
    const matched = Boolean(hasLike.get(target.id, req.user.id));
    if (matched) {
      notify({ userId: target.id, actorId: req.user.id, type: 'dating_match' });
    }
    res.status(matched ? 200 : 201).json({ liked: true, matched, userId: target.id });
  })
);

/** DELETE /dating/likes/:userId - withdraw a like. A match stops being a match. */
router.delete(
  '/dating/likes/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    // The like route accepts an id or a username; withdrawing has to resolve the
    // same way, or a username returns a success-shaped no-op.
    const target = selectUser.get(req.params.userId) || selectByHandle.get(req.params.userId);
    if (!target) throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
    const info = db.prepare('DELETE FROM dating_likes WHERE from_id = ? AND to_id = ?').run(req.user.id, target.id);
    res.json({ liked: false, removed: info.changes > 0, userId: target.id });
  })
);

/**
 * GET /dating/likes
 *
 * Who you liked, and how many people liked you. The second is a count and never a
 * list: a like is not disclosed to the person who did not give one.
 */
router.get(
  '/dating/likes',
  requireAuth,
  asyncHandler(async (req, res) => {
    const exclusion = blocks.userExclusion(req.user.id, 'to_id');
    const liked = db
      .prepare(`SELECT to_id FROM dating_likes WHERE from_id = @me AND ${exclusion.sql}`)
      .all({ me: req.user.id, ...exclusion.params })
      .map((row) => publicProfile(selectUser.get(row.to_id)))
      .filter(Boolean);
    const likedYou = db
      .prepare(`SELECT COUNT(*) AS n FROM dating_likes WHERE to_id = @me AND ${blocks.userExclusion(req.user.id, 'from_id', 'blockFrom').sql}`)
      .get({ me: req.user.id, ...blocks.userExclusion(req.user.id, 'from_id', 'blockFrom').params }).n;
    res.json({ liked, likedYou });
  })
);

/** GET /dating/matches - the mutual likes, and only those. */
router.get(
  '/dating/matches',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, u.looking_for, l.created_at AS matchedAt
           FROM dating_likes l
           JOIN users u ON u.id = l.to_id
           JOIN dating_likes back ON back.from_id = l.to_id AND back.to_id = l.from_id
          WHERE l.from_id = @me AND ${blocks.userExclusion(req.user.id, 'u.id').sql}
          ORDER BY l.created_at DESC`
      )
      .all({ me: req.user.id, ...blocks.userExclusion(req.user.id, 'u.id').params });

    res.json({ items: rows.map((row) => ({ ...publicProfile(row), matchedAt: row.matchedAt })) });
  })
);

module.exports = router;
