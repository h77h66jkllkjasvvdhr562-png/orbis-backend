'use strict';

/**
 * Direct messages. Deliberately small: send one, read a thread. Its purpose is
 * to give messagePolicy something real to enforce, so a "who can message me"
 * setting is not a decorative toggle.
 *
 * There is no realtime delivery, no read receipts beyond a read_at column, and
 * no group threads.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const blocks = require('../services/blocks');
const settings = require('../services/settings');

const router = express.Router();

const selectUser = db.prepare('SELECT * FROM users WHERE id = ?');
const selectByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');

const MESSAGE_SELECT = `
  SELECT m.id, m.sender_id, m.recipient_id, m.body, m.created_at, m.read_at,
         su.username AS sender_username, su.display_name AS sender_display_name, su.avatar_url AS sender_avatar_url
  FROM messages m JOIN users su ON su.id = m.sender_id
`;

function messageJson(row) {
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at || null,
    sender: {
      id: row.sender_id,
      username: row.sender_username,
      displayName: row.sender_display_name,
      avatarUrl: row.sender_avatar_url,
    },
  };
}

const sendSchema = s.object({
  toUserId: s.optional(s.string({ min: 1, max: 64 })),
  username: s.optional(s.username()),
  body: s.string({ min: 1, max: 2000, trim: false }),
});

/** POST /messages */
router.post(
  '/messages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(sendSchema, req.body || {});
    if (!body.toUserId && !body.username) {
      throw ApiError.validation('Tell us who to message', [
        { path: 'toUserId', message: 'provide toUserId or username' },
      ]);
    }
    const text = body.body.trim();
    if (!text) throw ApiError.validation('Message is empty', [{ path: 'body', message: 'cannot be blank' }]);

    const recipient = body.toUserId ? selectUser.get(body.toUserId) : selectByUsername.get(body.username);
    if (!recipient) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    if (recipient.id === req.user.id) {
      throw ApiError.badRequest('You cannot message yourself', [{ path: 'toUserId', message: 'is your own account' }]);
    }

    blocks.assertNotBlocked(req.user.id, recipient.id, 'You cannot message this user');
    settings.assertCanMessage(req.user, recipient);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare('INSERT INTO messages (id, sender_id, recipient_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      req.user.id,
      recipient.id,
      text,
      now
    );

    const row = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id);
    res.status(201).json({ message: messageJson(row) });
  })
);

/** GET /messages/:userId - the thread with one person, newest first. */
router.get(
  '/messages/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const other = selectUser.get(req.params.userId);
    if (!other) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    blocks.assertNotBlocked(req.user.id, other.id, 'You cannot message this user');

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const bind = { me: req.user.id, other: other.id, limit: limit + 1 };
    let cursorClause = '';
    if (cursor) {
      cursorClause = 'AND (m.created_at < @cc OR (m.created_at = @cc AND m.id < @ci))';
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `${MESSAGE_SELECT}
         WHERE ((m.sender_id = @me AND m.recipient_id = @other) OR (m.sender_id = @other AND m.recipient_id = @me))
         ${cursorClause}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      with: {
        id: other.id,
        username: other.username,
        displayName: other.display_name,
        avatarUrl: other.avatar_url,
      },
      items: page.map(messageJson),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

module.exports = router;
