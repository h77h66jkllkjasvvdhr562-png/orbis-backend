'use strict';

/**
 * Pages - PROVISIONAL.
 *
 * Designed from `pages`, `page_follows`, `page_views` plus the priority line
 * that pages are for businesses, shops, celebrities and institutions.
 *
 * Two invariants this file must keep (see CONTRACT.md, "Invariants that do not
 * change"):
 *  - page_views is a per-day counter, never a per-user row, so insights can say
 *    how many views a page got and cannot say who viewed it;
 *  - only the owner can post as the page.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const postService = require('../services/posts');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const { createPost, audienceFor } = require('../services/createPost');
const { notify } = require('../utils/notify');

const router = express.Router();

const selectPage = db.prepare('SELECT * FROM pages WHERE id = ?');
const countFollowers = db.prepare('SELECT COUNT(*) AS n FROM page_follows WHERE page_id = ?');
const isFollower = db.prepare('SELECT 1 AS x FROM page_follows WHERE page_id = ? AND user_id = ?');
const countPagePosts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE page_id = ? AND deleted_at IS NULL');
const bumpView = db.prepare(`
  INSERT INTO page_views (page_id, day, count) VALUES (?, ?, 1)
  ON CONFLICT(page_id, day) DO UPDATE SET count = count + 1
`);
const todayViews = db.prepare('SELECT count FROM page_views WHERE page_id = ? AND day = ?');

function today() {
  return new Date().toISOString().slice(0, 10);
}

function pageJson(row, viewerId, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    actionButton: row.action_button,
    verified: !!row.is_verified,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    followerCount: countFollowers.get(row.id).n,
    isFollowing: viewerId ? Boolean(isFollower.get(row.id, viewerId)) : false,
    ...extra,
  };
}

function findPage(id) {
  const row = selectPage.get(id);
  if (!row) throw ApiError.notFound('No such page', 'PAGE_NOT_FOUND');
  return row;
}

function assertOwner(row, userId) {
  if (row.owner_id !== userId) {
    throw ApiError.forbidden('Only the page owner can do that', 'NOT_PAGE_OWNER');
  }
}

const createSchema = s.object({
  name: s.string({ min: 1, max: 80 }),
  category: s.optional(s.string({ max: 40 })),
  actionButton: s.optional(s.string({ max: 30 })),
});

const updateSchema = s.object({
  name: s.optional(s.string({ min: 1, max: 80 })),
  category: s.optional(s.string({ max: 40 })),
  actionButton: s.optional(s.string({ max: 30 })),
});

/** POST /pages */
router.post(
  '/pages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const row = {
      id: crypto.randomUUID(),
      owner_id: req.user.id,
      name: body.name.trim(),
      category: (body.category || '').trim(),
      action_button: (body.actionButton || 'Contact').trim(),
      is_verified: 0,
      created_at: new Date().toISOString(),
    };
    db.prepare(
      'INSERT INTO pages (id, owner_id, name, category, action_button, is_verified, created_at) VALUES (@id, @owner_id, @name, @category, @action_button, @is_verified, @created_at)'
    ).run(row);
    res.status(201).json({ page: pageJson(row, req.user.id) });
  })
);

/** GET /pages?q=&category=&cursor=&limit= */
router.get(
  '/pages',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;

    const where = [];
    const bind = { limit: limit + 1 };
    if (req.query.q) {
      where.push('(p.name LIKE @q OR p.category LIKE @q)');
      bind.q = `%${String(req.query.q).slice(0, 80)}%`;
    }
    if (req.query.category) {
      where.push('p.category = @category');
      bind.category = String(req.query.category).slice(0, 40);
    }
    if (cursor) {
      where.push('(p.created_at < @cursorCreatedAt OR (p.created_at = @cursorCreatedAt AND p.id < @cursorId))');
      bind.cursorCreatedAt = cursor.c;
      bind.cursorId = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT p.* FROM pages p ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY p.created_at DESC, p.id DESC LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => pageJson(row, viewerId)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /pages/:id - a view by anyone other than the owner bumps today's counter. */
router.get(
  '/pages/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    const viewerId = req.user ? req.user.id : null;

    if (viewerId !== row.owner_id) {
      bumpView.run(row.id, today());
    }
    const views = todayViews.get(row.id, today());

    res.json({
      page: pageJson(row, viewerId, {
        viewsToday: views ? views.count : 0,
        postCount: countPagePosts.get(row.id).n,
      }),
    });
  })
);

/** PATCH /pages/:id - owner only. is_verified is not writable by anyone. */
router.patch(
  '/pages/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    assertOwner(row, req.user.id);
    const body = assertValid(updateSchema, req.body || {});

    const next = {
      name: body.name === undefined ? row.name : body.name.trim(),
      category: body.category === undefined ? row.category : body.category.trim(),
      action_button: body.actionButton === undefined ? row.action_button : body.actionButton.trim(),
    };
    db.prepare('UPDATE pages SET name = ?, category = ?, action_button = ? WHERE id = ?').run(
      next.name,
      next.category,
      next.action_button,
      row.id
    );
    res.json({ page: pageJson(selectPage.get(row.id), req.user.id) });
  })
);

/** DELETE /pages/:id - owner only. Its posts are deleted with it. */
router.delete(
  '/pages/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    assertOwner(row, req.user.id);
    const posts = countPagePosts.get(row.id).n;
    db.prepare('DELETE FROM pages WHERE id = ?').run(row.id);
    res.json({ deleted: true, pageId: row.id, postsDeleted: posts });
  })
);

/**
 * GET /pages/:id/delete-impact - owner only.
 * Same reason as the group route: deleting a page deletes its posts, so the
 * client shows the count and asks for a real confirmation before deleting.
 */
router.get(
  '/pages/:id/delete-impact',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    assertOwner(row, req.user.id);
    const posts = countPagePosts.get(row.id).n;
    const comments = db
      .prepare('SELECT COUNT(*) AS n FROM comments c JOIN posts p ON p.id = c.post_id WHERE p.page_id = ?')
      .get(row.id).n;
    res.json({
      pageId: row.id,
      posts,
      comments,
      followers: countFollowers.get(row.id).n,
      warning: `Deleting this page deletes ${posts} post(s) and ${comments} comment(s) published by the page. This cannot be undone.`,
    });
  })
);

/** POST /pages/:id/follow - idempotent. */
router.post(
  '/pages/:id/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    blocks.assertNotBlocked(req.user.id, row.owner_id);
    const info = db
      .prepare('INSERT OR IGNORE INTO page_follows (page_id, user_id, created_at) VALUES (?, ?, ?)')
      .run(row.id, req.user.id, new Date().toISOString());
    if (info.changes > 0) {
      notify({ userId: row.owner_id, actorId: req.user.id, type: 'follow' });
    }
    res.json({ following: true, created: info.changes > 0, pageId: row.id, followerCount: countFollowers.get(row.id).n });
  })
);

/** DELETE /pages/:id/follow - idempotent. */
router.delete(
  '/pages/:id/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    const info = db.prepare('DELETE FROM page_follows WHERE page_id = ? AND user_id = ?').run(row.id, req.user.id);
    res.json({ following: false, removed: info.changes > 0, pageId: row.id, followerCount: countFollowers.get(row.id).n });
  })
);

/** GET /pages/:id/posts */
router.get(
  '/pages/:id/posts',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    // No block filter here: a page is a public entity and a personal block does
    // not reach its content. The visibility predicate still applies.
    const result = postService.listPosts({
      viewerId,
      conditions: ['p.page_id = @pageId', viewerId ? settings.postVisibilityCondition() : '1 = 1'],
      params: { pageId: row.id, meId: viewerId },
      limit,
      cursor,
    });

    res.json({
      pageId: row.id,
      items: result.rows.map((item) => serialize.post(item)),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

/** POST /pages/:id/posts - the owner posts as the page. */
router.post(
  '/pages/:id/posts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    assertOwner(row, req.user.id);
    const body = assertValid(
      s.object({
        content: s.optional(s.string({ max: 20000, trim: false })),
        mediaUrl: s.optional(s.string({ max: 500 })),
        mediaType: s.optional(s.oneOf(['image', 'video'])),
        kind: s.optional(s.oneOf(['post', 'reel', 'video', 'article'])),
        title: s.optional(s.string({ max: 200, trim: false })),
      }),
      req.body || {}
    );

    const container = { pageId: row.id };
    const audience = audienceFor({ userId: req.user.id, container });
    const postId = createPost({ userId: req.user.id, body, container });
    const created = postService.getPostById(postId, req.user.id);
    res.status(201).json({ post: serialize.post(created, { audience }), audience });
  })
);

/**
 * GET /pages/:id/insights - owner only.
 * Aggregate counts by day. There is no per-user row to join to, so this route
 * cannot name a viewer, and that is deliberate.
 */
router.get(
  '/pages/:id/insights',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPage(req.params.id);
    assertOwner(row, req.user.id);

    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 90);
    const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
    const views = db
      .prepare('SELECT day, count FROM page_views WHERE page_id = ? AND day >= ? ORDER BY day ASC')
      .all(row.id, since);

    res.json({
      pageId: row.id,
      days,
      followers: countFollowers.get(row.id).n,
      posts: countPagePosts.get(row.id).n,
      views,
      totalViews: views.reduce((sum, v) => sum + v.count, 0),
      note: 'Views are counted per day, not per person. This endpoint cannot identify who viewed the page.',
    });
  })
);

module.exports = router;
