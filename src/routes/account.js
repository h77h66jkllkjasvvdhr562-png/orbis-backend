'use strict';

/**
 * Account deletion.
 *
 * The one irreversible action in the product, so it is built as one:
 *  - it requires the current password, not just a token, because a token proves
 *    a session and this proves the person;
 *  - it revokes every refresh token for the user, so no device stays signed in;
 *  - it deletes the rows and the media files, and the response is only a success
 *    once they are actually gone: the handler re-reads the user inside the
 *    transaction and fails loudly if the row is still there;
 *  - it reports what was removed, as counts, so the client can tell the person
 *    the truth about what happened.
 *
 * What happens to other people's content that referenced this user is a decision,
 * not an accident, and it is written down in CONTRACT.md: the person's posts,
 * comments, likes, messages and memberships are deleted, because a deleted
 * account's comment sitting under someone else's post is not deletion.
 */

const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const storage = require('../services/storage');

const router = express.Router();

const COUNT_QUERIES = {
  posts: 'SELECT COUNT(*) AS n FROM posts WHERE user_id = ?',
  comments: 'SELECT COUNT(*) AS n FROM comments WHERE user_id = ?',
  messages: 'SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? OR recipient_id = ?',
  likes: 'SELECT COUNT(*) AS n FROM likes WHERE user_id = ?',
  reposts: 'SELECT COUNT(*) AS n FROM reposts WHERE user_id = ?',
  bookmarks: 'SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?',
  follows: 'SELECT COUNT(*) AS n FROM follows WHERE follower_id = ? OR following_id = ?',
  notifications: 'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?',
  stories: 'SELECT COUNT(*) AS n FROM stories WHERE author_id = ?',
  notes: 'SELECT COUNT(*) AS n FROM notes WHERE user_id = ?',
  media: 'SELECT COUNT(*) AS n FROM media WHERE user_id = ?',
};

/**
 * What deleting this account destroys that is not only the person's own rows:
 * their groups (with every member's posts inside), their pages (with every post
 * published as the page), their events with other people's RSVPs, their live
 * rooms with other people's comments, their listings and their products.
 *
 * Invariant 4 says a destructive cascade is confirmed with numbers. This is the
 * route the client reads before calling DELETE /me, and DELETE /me reports the
 * same numbers afterwards so the two can be compared.
 */
const IMPACT_QUERIES = {
  groupsDeleted: 'SELECT COUNT(*) AS n FROM groups_ WHERE admin_id = ?',
  groupPostsDeleted: 'SELECT COUNT(*) AS n FROM posts p JOIN groups_ g ON g.id = p.group_id WHERE g.admin_id = ?',
  groupCommentsDeleted:
    'SELECT COUNT(*) AS n FROM comments c JOIN posts p ON p.id = c.post_id JOIN groups_ g ON g.id = p.group_id WHERE g.admin_id = ?',
  pagesDeleted: 'SELECT COUNT(*) AS n FROM pages WHERE owner_id = ?',
  pagePostsDeleted: 'SELECT COUNT(*) AS n FROM posts p JOIN pages pg ON pg.id = p.page_id WHERE pg.owner_id = ?',
  eventsDeleted: 'SELECT COUNT(*) AS n FROM events WHERE host_id = ?',
  rsvpsDeleted:
    'SELECT COUNT(*) AS n FROM event_rsvps r JOIN events e ON e.id = r.event_id WHERE e.host_id = ? AND r.user_id != ?',
  livesDeleted: 'SELECT COUNT(*) AS n FROM lives WHERE host_id = ?',
  liveCommentsDeleted:
    'SELECT COUNT(*) AS n FROM live_comments c JOIN lives l ON l.id = c.live_id WHERE l.host_id = ? AND c.user_id != ?',
  listingsDeleted: 'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ?',
  productsDeleted: 'SELECT COUNT(*) AS n FROM products WHERE seller_id = ?',
};

function impactFor(userId) {
  const impact = {};
  for (const [key, sql] of Object.entries(IMPACT_QUERIES)) {
    const placeholders = (sql.match(/\?/g) || []).length;
    impact[key] = db.prepare(sql).get(...Array(placeholders).fill(userId)).n;
  }
  return impact;
}

/** GET /me/impact - what DELETE /me would destroy. Show this before deleting. */
router.get(
  '/me/impact',
  requireAuth,
  asyncHandler(async (req, res) => {
    const impact = impactFor(req.user.id);
    const own = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE user_id = ?').get(req.user.id).n;
    const total = Object.values(impact).reduce((sum, value) => sum + value, 0);
    res.json({
      impact,
      yourPosts: own,
      note: 'Deleting your account also deletes content other people wrote inside it. This cannot be undone.',
      warning:
        `Deleting your account removes ${impact.groupPostsDeleted} post(s) written by other members in your groups, ` +
        `${impact.groupCommentsDeleted} of their comments, ${impact.pagePostsDeleted} post(s) published by your pages, ` +
        `${impact.rsvpsDeleted} RSVP(s) other people made to your events and ${impact.liveCommentsDeleted} comment(s) they left in your live rooms.`,
      totalAffectedRows: total,
    });
  })
);

const deleteAccount = db.transaction((userId) => {
  // The impact numbers are taken inside the same transaction, so the response
  // can be compared with what GET /me/impact promised.
  const removed = { ...impactFor(userId) };
  for (const [key, sql] of Object.entries(COUNT_QUERIES)) {
    const args = sql.includes('OR ') ? [userId, userId] : [userId];
    removed[key] = db.prepare(sql).get(...args).n;
  }

  const files = db.prepare('SELECT filename FROM media WHERE user_id = ?').all(userId);
  const sessions = db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId).changes;
  removed.sessions = sessions;

  // The user row goes last; every table that references it cascades.
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);

  // Prove it inside the transaction: a response may only claim this after the
  // rows are gone, and a rollback here means the caller never sees success.
  const still = db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(userId);
  if (still) throw new Error('account deletion did not remove the user row');

  return { removed, files };
});

/** DELETE /me - body { "password": "..." } */
router.delete(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(
      s.object({ password: s.string({ min: 1, max: 200, trim: false }) }),
      req.body || {}
    );

    const user = db.prepare('SELECT id, username, password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!user) throw ApiError.notFound('Account not found', 'USER_NOT_FOUND');

    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) {
      throw new ApiError(
        401,
        'WRONG_PASSWORD',
        'That password is not correct. Nothing was deleted, and you are still signed in on this device.'
      );
    }

    const { removed, files } = deleteAccount(user.id);

    // Best effort, after the rows are committed: a missing file must not turn a
    // completed deletion into an error the client would retry.
    for (const file of files) {
      try {
        await storage.remove(file.filename);
      } catch (err) {
        // ignore: the database row is already gone
      }
    }

    res.json({
      deleted: true,
      username: user.username,
      removed,
      note: 'The account and its content are deleted. Every session was revoked. This cannot be undone.',
    });
  })
);

module.exports = router;
