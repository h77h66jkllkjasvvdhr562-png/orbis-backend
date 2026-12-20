'use strict';

/**
 * Lists (the X feature): a named set of people whose posts you can read as
 * their own feed. Routes 24 to 26 in CONTRACT.md.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const postService = require('../services/posts');
const blocks = require('../services/blocks');
const settings = require('../services/settings');

const router = express.Router();

const selectList = db.prepare('SELECT * FROM lists WHERE id = ?');
const selectByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');

function listJson(row) {
  return {
    id: row.id,
    name: row.name,
    private: !!row.is_private,
    ownerId: row.owner_id,
    createdAt: row.created_at,
  };
}

const createSchema = s.object({
  name: s.string({ min: 1, max: 60 }),
  private: s.optional(s.boolean()),
});

/** POST /lists */
router.post(
  '/lists',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const row = {
      id: crypto.randomUUID(),
      owner_id: req.user.id,
      name: body.name,
      is_private: body.private ? 1 : 0,
      created_at: new Date().toISOString(),
    };
    db.prepare('INSERT INTO lists (id, owner_id, name, is_private, created_at) VALUES (@id, @owner_id, @name, @is_private, @created_at)').run(row);
    res.status(201).json({ list: listJson(row) });
  })
);

/** POST /lists/:id/members/:username - owner only, idempotent. */
router.post(
  '/lists/:id/members/:username',
  requireAuth,
  asyncHandler(async (req, res) => {
    const list = selectList.get(req.params.id);
    if (!list) throw ApiError.notFound('List not found', 'LIST_NOT_FOUND');
    if (list.owner_id !== req.user.id) throw ApiError.forbidden('Only the owner can change this list', 'NOT_LIST_OWNER');

    const target = selectByUsername.get(req.params.username);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    blocks.assertNotBlocked(req.user.id, target.id, 'You cannot add this user to a list');

    const info = db
      .prepare('INSERT OR IGNORE INTO list_members (list_id, user_id, created_at) VALUES (?, ?, ?)')
      .run(list.id, target.id, new Date().toISOString());

    const total = db.prepare('SELECT COUNT(*) AS n FROM list_members WHERE list_id = ?').get(list.id).n;
    res.json({
      listId: list.id,
      added: info.changes > 0,
      memberCount: total,
      user: serialize.publicUser(target),
    });
  })
);

/** GET /lists/:id/feed - a private list is owner only. */
router.get(
  '/lists/:id/feed',
  requireAuth,
  asyncHandler(async (req, res) => {
    const list = selectList.get(req.params.id);
    if (!list) throw ApiError.notFound('List not found', 'LIST_NOT_FOUND');
    if (list.is_private && list.owner_id !== req.user.id) {
      throw ApiError.forbidden('This list is private', 'LIST_PRIVATE');
    }

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);

    const result = postService.listPosts({
      viewerId: req.user.id,
      conditions: [
        'p.parent_id IS NULL',
        'p.user_id IN (SELECT user_id FROM list_members WHERE list_id = @listId)',
        blocks.postVisibilityFilter(req.user.id).sql,
        settings.postVisibilityCondition(),
      ],
      params: { listId: list.id, meId: req.user.id },
      limit,
      cursor,
    });

    res.json({
      list: listJson(list),
      items: result.rows.map((row) => ({
        ...serialize.post(row),
        reason: { code: 'list_member', label: 'From someone on this list', detail: `List: ${list.name}` },
      })),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

module.exports = router;
