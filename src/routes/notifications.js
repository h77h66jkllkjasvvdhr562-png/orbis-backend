'use strict';

const express = require('express');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');

const router = express.Router();

const NOTIFICATION_SELECT = `
  SELECT n.id, n.type, n.post_id, n.comment_id, n.friend_request_id, n.read_at, n.created_at, n.actor_id,
         a.username AS actor_username, a.display_name AS actor_display_name, a.avatar_url AS actor_avatar_url
  FROM notifications n
  LEFT JOIN users a ON a.id = n.actor_id
`;

/** GET /notifications?limit=&cursor=&unreadOnly=true */
router.get(
  '/notifications',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const unreadOnly = req.query.unreadOnly === 'true' || req.query.unreadOnly === '1';

    const where = ['n.user_id = @userId'];
    const bind = { userId: req.user.id, limit: limit + 1 };

    if (unreadOnly) where.push('n.read_at IS NULL');
    if (cursor) {
      where.push('(n.created_at < @cc OR (n.created_at = @cc AND n.id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `${NOTIFICATION_SELECT}
         WHERE ${where.join(' AND ')}
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    const unreadCount = db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .get(req.user.id).n;

    res.json({
      items: page.map((row) => serialize.notification(row)),
      unreadCount,
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** POST /notifications/read-all */
router.post(
  '/notifications/read-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    const info = db
      .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
      .run(new Date().toISOString(), req.user.id);
    res.json({ markedRead: info.changes });
  })
);

/** POST /notifications/:id/read */
router.post(
  '/notifications/:id/read',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id);
    if (!row) throw ApiError.notFound('Notification not found', 'NOTIFICATION_NOT_FOUND');
    if (row.user_id !== req.user.id) {
      throw ApiError.forbidden('Not your notification', 'NOT_NOTIFICATION_OWNER');
    }

    const readAt = row.read_at || new Date().toISOString();
    if (!row.read_at) {
      db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(readAt, row.id);
    }

    const unreadCount = db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .get(req.user.id).n;

    res.json({ id: row.id, readAt, unreadCount });
  })
);

module.exports = router;
