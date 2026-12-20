'use strict';

/**
 * GET /blocks - who I have blocked, so the settings screen can list them and
 * offer "unblock". Blocked people cannot be looked up through /users/:id, so
 * this list is the only place their profile is still reachable.
 */

const express = require('express');
const { asyncHandler } = require('../utils/errors');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const blocks = require('../services/blocks');

const router = express.Router();

router.get(
  '/blocks',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const result = blocks.listBlocked(req.user.id, { limit, cursor });

    res.json({
      items: result.rows.map((row) =>
        serialize.publicUser(row, { blockedAt: row.blocked_at, isBlocked: true })
      ),
      total: result.total,
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

module.exports = router;
