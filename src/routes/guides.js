'use strict';

/**
 * Guides - PROVISIONAL.
 *
 * Designed from the `guides` and `guide_items` tables: a guide is an owner's
 * ordered list of existing posts. The spec file gives no behaviour, so this
 * keeps to what the tables say and adds the one rule the rest of the server
 * already enforces everywhere: a guide shows a post only if the viewer is allowed
 * to see that post, so a private account's post cannot leak through someone
 * else's guide. The list is filtered through the same visibility predicate as
 * every feed, and the count the owner sees is the count of posts that exist in
 * the guide, not the count the viewer can see.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const postService = require('../services/posts');
const serialize = require('../utils/serialize');
const visibility = require('../services/visibility');

const router = express.Router();

const selectGuide = db.prepare('SELECT * FROM guides WHERE id = ?');
const selectUser = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?');
const selectPost = db.prepare('SELECT id, user_id FROM posts WHERE id = ? AND deleted_at IS NULL');

function userJson(id) {
  const row = selectUser.get(id);
  return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
}

function guideJson(row, extra = {}) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM guide_items WHERE guide_id = ?').get(row.id).n;
  return {
    id: row.id,
    title: row.title,
    ownerId: row.owner_id,
    owner: userJson(row.owner_id),
    createdAt: row.created_at,
    itemCount: count,
    ...extra,
  };
}

function findGuide(id) {
  const row = selectGuide.get(id);
  if (!row) throw ApiError.notFound('No such guide', 'GUIDE_NOT_FOUND');
  return row;
}

function assertOwner(row, userId) {
  if (row.owner_id !== userId) {
    throw ApiError.forbidden('Only the owner can do that', 'NOT_GUIDE_OWNER');
  }
}

function assertNotBlocked(row, viewerId) {
  if (viewerId) blocks.assertNotBlocked(viewerId, row.owner_id);
}

/** POST /guides */
router.post(
  '/guides',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(s.object({ title: s.string({ min: 1, max: 120 }) }), req.body || {});
    const row = { id: crypto.randomUUID(), owner_id: req.user.id, title: body.title.trim(), created_at: new Date().toISOString() };
    db.prepare('INSERT INTO guides (id, owner_id, title, created_at) VALUES (@id, @owner_id, @title, @created_at)').run(row);
    res.status(201).json({ guide: guideJson(row) });
  })
);

/** GET /guides?mine=1&q=&cursor=&limit= */
router.get(
  '/guides',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const where = [];
    const bind = { limit: limit + 1, me: viewerId };

    if (req.query.q) {
      where.push('g.title LIKE @q');
      bind.q = `%${String(req.query.q)}%`;
    }
    if (req.query.mine === '1') {
      if (!viewerId) throw ApiError.unauthorized('Sign in to list your guides', 'AUTH_REQUIRED');
      where.push('g.owner_id = @me');
    }
    if (viewerId) {
      where.push(
        'g.owner_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND g.owner_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(g.created_at < @cc OR (g.created_at = @cc AND g.id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(`SELECT g.* FROM guides g ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY g.created_at DESC, g.id DESC LIMIT @limit`)
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => guideJson(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /guides/:id - the guide and the posts in it the viewer may see. */
router.get(
  '/guides/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findGuide(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertNotBlocked(row, viewerId);

    const limit = parseLimit(req.query.limit);
    const blockFilter = viewerId ? blocks.postVisibilityFilter(viewerId) : { sql: '1 = 1', params: {} };
    const items = postService.listPosts({
      viewerId,
      conditions: [
        'p.id IN (SELECT post_id FROM guide_items WHERE guide_id = @guideId)',
        blockFilter.sql,
        viewerId ? settings.postVisibilityCondition() : '1 = 1',
      ],
      params: { guideId: row.id, ...blockFilter.params, meId: viewerId },
      limit,
    });

    res.json({
      guide: guideJson(row),
      items: items.rows.map((post) => serialize.post(post)),
      nextCursor: items.nextCursor ? encodeCursor(items.nextCursor) : null,
    });
  })
);

/** PATCH /guides/:id */
router.patch(
  '/guides/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findGuide(req.params.id);
    assertOwner(row, req.user.id);
    const body = assertValid(s.object({ title: s.string({ min: 1, max: 120 }) }), req.body || {});
    db.prepare('UPDATE guides SET title = ? WHERE id = ?').run(body.title.trim(), row.id);
    res.json({ guide: guideJson(selectGuide.get(row.id)) });
  })
);

/** DELETE /guides/:id - owner only. The posts themselves are not touched. */
router.delete(
  '/guides/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findGuide(req.params.id);
    assertOwner(row, req.user.id);
    const items = db.prepare('SELECT COUNT(*) AS n FROM guide_items WHERE guide_id = ?').get(row.id).n;
    db.prepare('DELETE FROM guides WHERE id = ?').run(row.id);
    res.json({ deleted: true, guideId: row.id, itemsRemoved: items, postsDeleted: 0 });
  })
);

/** POST /guides/:id/items - owner adds a post. Adding the same post twice is idempotent. */
router.post(
  '/guides/:id/items',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findGuide(req.params.id);
    assertOwner(row, req.user.id);
    const body = assertValid(s.object({ postId: s.string({ min: 1, max: 64 }) }), req.body || {});
    const post = selectPost.get(body.postId);
    if (!post) throw ApiError.notFound('No such post', 'POST_NOT_FOUND');
    // A guide may only hold posts its owner can see. Without this, itemCount says
    // one while the guide shows nothing, which leaks that a hidden post exists.
    if (!visibility.canViewPost(post.id, req.user.id)) {
      throw ApiError.notFound('No such post', 'POST_NOT_FOUND');
    }

    const position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM guide_items WHERE guide_id = ?').get(row.id).next;
    db.prepare('INSERT OR IGNORE INTO guide_items (guide_id, post_id, position) VALUES (?, ?, ?)').run(row.id, post.id, position);
    res.status(201).json({ guideId: row.id, postId: post.id, itemCount: guideJson(row).itemCount });
  })
);

/** DELETE /guides/:id/items/:postId */
router.delete(
  '/guides/:id/items/:postId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findGuide(req.params.id);
    assertOwner(row, req.user.id);
    const info = db.prepare('DELETE FROM guide_items WHERE guide_id = ? AND post_id = ?').run(row.id, req.params.postId);
    if (!info.changes) throw ApiError.notFound('That post is not in this guide', 'NOT_IN_GUIDE');
    res.json({ guideId: row.id, postId: req.params.postId, removed: true, itemCount: guideJson(row).itemCount });
  })
);

module.exports = router;
