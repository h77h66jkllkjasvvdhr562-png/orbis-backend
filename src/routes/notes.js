'use strict';

/**
 * Notes: a short text status that lives for 24 hours, shown near messages.
 * Routes 31 and 32 in CONTRACT.md.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { parseLimit } = require('../utils/pagination');

const router = express.Router();

const NOTE_TTL_HOURS = 24;

const createSchema = s.object({ text: s.string({ min: 1, max: 60 }) });

/** POST /notes */
router.post(
  '/notes',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const row = {
      id: crypto.randomUUID(),
      user_id: req.user.id,
      text: body.text,
      created_at: new Date().toISOString(),
    };
    db.prepare('INSERT INTO notes (id, user_id, text, created_at) VALUES (@id, @user_id, @text, @created_at)').run(row);

    res.status(201).json({
      note: {
        id: row.id,
        text: row.text,
        createdAt: row.created_at,
        expiresAt: new Date(Date.now() + NOTE_TTL_HOURS * 3600000).toISOString(),
      },
    });
  })
);

/** GET /notes - you and the people you follow, last 24 hours. */
router.get(
  '/notes',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cutoff = new Date(Date.now() - NOTE_TTL_HOURS * 3600000).toISOString();

    const rows = db
      .prepare(
        `SELECT n.id, n.text, n.created_at, u.id AS user_id, u.username, u.display_name, u.avatar_url
         FROM notes n JOIN users u ON u.id = n.user_id
         WHERE n.created_at >= @cutoff
           AND (n.user_id = @me OR n.user_id IN (SELECT following_id FROM follows WHERE follower_id = @me))
           AND n.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
           AND n.user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)
         ORDER BY n.created_at DESC
         LIMIT @limit`
      )
      .all({ cutoff, me: req.user.id, limit });

    res.json({
      ttlHours: NOTE_TTL_HOURS,
      items: rows.map((row) => ({
        id: row.id,
        text: row.text,
        createdAt: row.created_at,
        author: {
          id: row.user_id,
          username: row.username,
          displayName: row.display_name,
          avatarUrl: row.avatar_url,
        },
      })),
    });
  })
);

module.exports = router;
