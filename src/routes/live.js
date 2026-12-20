'use strict';

/**
 * Watch and Live - PROVISIONAL, metadata only.
 *
 * Designed from `lives`, `live_guests`, `live_comments`. Watch has no table in
 * the spec, so it is a view over existing posts with kind 'video' or 'article'
 * rather than an invented table.
 *
 * THERE IS NO STREAMING TRANSPORT HERE. This API carries the room, the roster,
 * the comments and the start/end state. It carries no audio and no video. The
 * app must not present a player that cannot play: either the screen says the
 * stream is not available in this build, or the feature stays hidden until the
 * transport is chosen. See CONTRACT.md, "Open question: the transport for Live
 * and Spaces".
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
const { notify } = require('../utils/notify');

const router = express.Router();

const selectLive = db.prepare('SELECT * FROM lives WHERE id = ?');
const countGuests = db.prepare('SELECT COUNT(*) AS n FROM live_guests WHERE live_id = ?');
const countComments = db.prepare('SELECT COUNT(*) AS n FROM live_comments WHERE live_id = ?');
const selectUser = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?');
const selectByHandle = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE username = ? COLLATE NOCASE');

function hostJson(userId) {
  const row = selectUser.get(userId);
  return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
}

function liveJson(row, extra = {}) {
  return {
    id: row.id,
    title: row.title,
    hostId: row.host_id,
    host: hostJson(row.host_id),
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at || null,
    guestCount: countGuests.get(row.id).n,
    commentCount: countComments.get(row.id).n,
    // Stated in the payload so the client cannot mistake this for a player.
    transport: 'none',
    ...extra,
  };
}

function findLive(id) {
  const row = selectLive.get(id);
  if (!row) throw ApiError.notFound('No such live', 'LIVE_NOT_FOUND');
  return row;
}

function assertHost(row, userId) {
  if (row.host_id !== userId) {
    throw ApiError.forbidden('Only the host can do that', 'NOT_LIVE_HOST');
  }
}

function resolveUser(handle) {
  const row = selectUser.get(handle) || selectByHandle.get(handle);
  if (!row) throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
  return row;
}

/** GET /watch - long video and articles, newest first. No new table. */
router.get(
  '/watch',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const viewerId = req.user ? req.user.id : null;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const blockFilter = viewerId ? blocks.postVisibilityFilter(viewerId) : { sql: '1 = 1', params: {} };

    const result = postService.listPosts({
      viewerId,
      conditions: [
        "p.kind IN ('video', 'article')",
        blockFilter.sql,
        viewerId ? settings.postVisibilityCondition() : '1 = 1',
      ],
      params: { ...blockFilter.params, meId: viewerId },
      limit,
      cursor,
    });

    res.json({
      items: result.rows.map((row) => serialize.post(row)),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
      transport: 'none',
      note: 'Video posts carry a mediaUrl the app plays directly. There is no live stream transport in this build.',
    });
  })
);

/** POST /lives - host starts a room. Metadata only. */
router.post(
  '/lives',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(s.object({ title: s.string({ min: 1, max: 120 }) }), req.body || {});
    const row = {
      id: crypto.randomUUID(),
      host_id: req.user.id,
      title: body.title.trim(),
      status: 'live',
      started_at: new Date().toISOString(),
      ended_at: '',
    };
    db.prepare(
      'INSERT INTO lives (id, host_id, title, status, started_at, ended_at) VALUES (@id, @host_id, @title, @status, @started_at, @ended_at)'
    ).run(row);
    res.status(201).json({ live: liveJson(row) });
  })
);

/** GET /lives?status=live|ended&cursor=&limit= */
router.get(
  '/lives',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const status = ['live', 'ended'].includes(req.query.status) ? req.query.status : 'live';

    const where = ['l.status = @status'];
    const bind = { status, limit: limit + 1, me: viewerId };
    if (viewerId) {
      where.push(
        'l.host_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND l.host_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(l.started_at < @cursorTime OR (l.started_at = @cursorTime AND l.id < @cursorId))');
      bind.cursorTime = cursor.t;
      bind.cursorId = cursor.i;
    }

    const rows = db
      .prepare(`SELECT l.* FROM lives l WHERE ${where.join(' AND ')} ORDER BY l.started_at DESC, l.id DESC LIMIT @limit`)
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      status,
      items: page.map((row) => liveJson(row)),
      nextCursor: hasMore && last ? encodeCursor({ t: last.started_at, i: last.id }) : null,
    });
  })
);

/** GET /lives/:id - the room, its guests and the newest comments. */
router.get(
  '/lives/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findLive(req.params.id);
    if (req.user) {
      blocks.assertNotBlocked(req.user.id, row.host_id);
    }
    const guests = db
      .prepare('SELECT user_id FROM live_guests WHERE live_id = ? ORDER BY rowid ASC')
      .all(row.id)
      .map((guest) => hostJson(guest.user_id))
      .filter(Boolean);
    const comments = db
      .prepare('SELECT * FROM live_comments WHERE live_id = ? ORDER BY created_at DESC, id DESC LIMIT 20')
      .all(row.id)
      .map((comment) => commentJson(comment));

    res.json({ live: liveJson(row, { guests, comments }) });
  })
);

/** POST /lives/:id/end - host only, idempotent. */
router.post(
  '/lives/:id/end',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findLive(req.params.id);
    assertHost(row, req.user.id);
    if (row.status !== 'ended') {
      db.prepare("UPDATE lives SET status = 'ended', ended_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    }
    res.json({ live: liveJson(selectLive.get(row.id)) });
  })
);

/** POST /lives/:id/guests/:userId - host adds a guest. */
router.post(
  '/lives/:id/guests/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findLive(req.params.id);
    assertHost(row, req.user.id);
    const user = resolveUser(req.params.userId);
    blocks.assertNotBlocked(req.user.id, user.id);
    const info = db.prepare('INSERT OR IGNORE INTO live_guests (live_id, user_id) VALUES (?, ?)').run(row.id, user.id);
    if (info.changes > 0) notify({ userId: user.id, actorId: req.user.id, type: 'live_guest' });
    const guests = db
      .prepare('SELECT user_id FROM live_guests WHERE live_id = ? ORDER BY rowid ASC')
      .all(row.id)
      .map((guest) => hostJson(guest.user_id));
    res.json({ guests, guestCount: guests.length, liveId: row.id });
  })
);

/** DELETE /lives/:id/guests/:userId - host only, idempotent. */
router.delete(
  '/lives/:id/guests/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findLive(req.params.id);
    assertHost(row, req.user.id);
    const user = resolveUser(req.params.userId);
    const info = db.prepare('DELETE FROM live_guests WHERE live_id = ? AND user_id = ?').run(row.id, user.id);
    const guests = db
      .prepare('SELECT user_id FROM live_guests WHERE live_id = ? ORDER BY rowid ASC')
      .all(row.id)
      .map((guest) => hostJson(guest.user_id));
    res.json({ guests, removed: info.changes > 0, liveId: row.id });
  })
);

function commentJson(row) {
  return {
    id: row.id,
    liveId: row.live_id,
    text: row.text,
    createdAt: row.created_at,
    author: hostJson(row.user_id),
  };
}

/**
 * GET /lives/:id/comments?after=<commentId>&cursor=&limit=
 * `after` returns comments newer than that id, for polling while the room is open.
 */
router.get(
  '/lives/:id/comments',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findLive(req.params.id);
    if (req.user) {
      blocks.assertNotBlocked(req.user.id, row.host_id);
    }
    const limit = parseLimit(req.query.limit);
    const after = req.query.after ? db.prepare('SELECT created_at, id FROM live_comments WHERE id = ?').get(req.query.after) : null;

    const where = ['live_id = @liveId'];
    const bind = { liveId: row.id, limit: limit + 1 };
    if (after) {
      where.push('(created_at > @afterTime OR (created_at = @afterTime AND id > @afterId))');
      bind.afterTime = after.created_at;
      bind.afterId = after.id;
    }

    const rows = db
      .prepare(`SELECT * FROM live_comments WHERE ${where.join(' AND ')} ORDER BY created_at ASC, id ASC LIMIT @limit`)
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      liveId: row.id,
      items: page.map((comment) => commentJson(comment)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** POST /lives/:id/comments - refused once the room has ended. */
router.post(
  '/lives/:id/comments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findLive(req.params.id);
    blocks.assertNotBlocked(req.user.id, row.host_id);
    if (row.status === 'ended') {
      throw ApiError.badRequest('This live has ended, so comments are closed', [
        { path: 'liveId', message: 'the live has ended' },
      ]);
    }
    const body = assertValid(s.object({ text: s.string({ min: 1, max: 500 }) }), req.body || {});
    const comment = {
      id: crypto.randomUUID(),
      live_id: row.id,
      user_id: req.user.id,
      text: body.text.trim(),
      created_at: new Date().toISOString(),
    };
    db.prepare(
      'INSERT INTO live_comments (id, live_id, user_id, text, created_at) VALUES (@id, @live_id, @user_id, @text, @created_at)'
    ).run(comment);
    res.status(201).json({ comment: commentJson(comment) });
  })
);

module.exports = router;
