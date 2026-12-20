'use strict';

/**
 * Channels - PROVISIONAL.
 *
 * Designed from the `channels`, `channel_subs` and `channel_updates` tables. The
 * spec file gives no behaviour for them, so this follows what the tables say: one
 * owner, subscribers, and updates the owner posts. An update is broadcast text,
 * not a post, so it does not appear in feeds and carries no media.
 *
 * Only the owner posts updates; a subscriber cannot. Subscribing is public and
 * idempotent. A block hides the channel from both sides (404, not 403).
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const blocks = require('../services/blocks');
const { notify } = require('../utils/notify');

const router = express.Router();

const selectChannel = db.prepare('SELECT * FROM channels WHERE id = ?');
const selectSub = db.prepare('SELECT 1 AS ok FROM channel_subs WHERE channel_id = ? AND user_id = ?');
const countSubs = db.prepare('SELECT COUNT(*) AS n FROM channel_subs WHERE channel_id = ?');
const selectUser = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?');

function userJson(id) {
  const row = selectUser.get(id);
  return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
}

function channelJson(row, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    owner: userJson(row.owner_id),
    createdAt: row.created_at,
    subscriberCount: countSubs.get(row.id).n,
    ...extra,
  };
}

function findChannel(id) {
  const row = selectChannel.get(id);
  if (!row) throw ApiError.notFound('No such channel', 'CHANNEL_NOT_FOUND');
  return row;
}

function assertOwner(row, userId) {
  if (row.owner_id !== userId) {
    throw ApiError.forbidden('Only the owner can do that', 'NOT_CHANNEL_OWNER');
  }
}

function assertNotBlocked(row, viewerId) {
  if (viewerId) blocks.assertNotBlocked(viewerId, row.owner_id);
}

/** POST /channels */
router.post(
  '/channels',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(s.object({ name: s.string({ min: 1, max: 120 }) }), req.body || {});
    const row = { id: crypto.randomUUID(), owner_id: req.user.id, name: body.name.trim(), created_at: new Date().toISOString() };
    db.prepare('INSERT INTO channels (id, owner_id, name, created_at) VALUES (@id, @owner_id, @name, @created_at)').run(row);
    res.status(201).json({ channel: channelJson(row, { subscribed: false }) });
  })
);

/** GET /channels?mine=1&q=&cursor=&limit= */
router.get(
  '/channels',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const where = [];
    const bind = { limit: limit + 1, me: viewerId };

    if (req.query.q) {
      where.push('c.name LIKE @q');
      bind.q = `%${String(req.query.q)}%`;
    }
    if (req.query.mine === '1') {
      if (!viewerId) throw ApiError.unauthorized('Sign in to list your channels', 'AUTH_REQUIRED');
      where.push('c.id IN (SELECT channel_id FROM channel_subs WHERE user_id = @me)');
    }
    if (viewerId) {
      where.push(
        'c.owner_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND c.owner_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(c.created_at < @cc OR (c.created_at = @cc AND c.id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(`SELECT c.* FROM channels c ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.created_at DESC, c.id DESC LIMIT @limit`)
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => channelJson(row, { subscribed: viewerId ? Boolean(selectSub.get(row.id, viewerId)) : false })),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /channels/:id */
router.get(
  '/channels/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertNotBlocked(row, viewerId);
    res.json({ channel: channelJson(row, { subscribed: viewerId ? Boolean(selectSub.get(row.id, viewerId)) : false }) });
  })
);

/** PATCH /channels/:id - owner renames it. */
router.patch(
  '/channels/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    assertOwner(row, req.user.id);
    const body = assertValid(s.object({ name: s.string({ min: 1, max: 120 }) }), req.body || {});
    db.prepare('UPDATE channels SET name = ? WHERE id = ?').run(body.name.trim(), row.id);
    res.json({ channel: channelJson(selectChannel.get(row.id)) });
  })
);

/** DELETE /channels/:id - owner only. Updates and subscriptions go with it. */
router.delete(
  '/channels/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    assertOwner(row, req.user.id);
    const updates = db.prepare('SELECT COUNT(*) AS n FROM channel_updates WHERE channel_id = ?').get(row.id).n;
    const subs = countSubs.get(row.id).n;
    db.prepare('DELETE FROM channels WHERE id = ?').run(row.id);
    res.json({ deleted: true, channelId: row.id, updatesDeleted: updates, subscribersRemoved: subs });
  })
);

/** POST /channels/:id/subscribe */
router.post(
  '/channels/:id/subscribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    assertNotBlocked(row, req.user.id);
    db.prepare('INSERT OR IGNORE INTO channel_subs (channel_id, user_id, created_at) VALUES (?, ?, ?)').run(
      row.id,
      req.user.id,
      new Date().toISOString()
    );
    res.json({ channelId: row.id, subscribed: true, subscriberCount: countSubs.get(row.id).n });
  })
);

/** POST /channels/:id/unsubscribe */
router.post(
  '/channels/:id/unsubscribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    const info = db.prepare('DELETE FROM channel_subs WHERE channel_id = ? AND user_id = ?').run(row.id, req.user.id);
    res.json({ channelId: row.id, subscribed: false, unsubscribed: info.changes > 0, subscriberCount: countSubs.get(row.id).n });
  })
);

/** GET /channels/:id/updates?cursor=&limit= - newest first. */
router.get(
  '/channels/:id/updates',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertNotBlocked(row, viewerId);

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const where = ['channel_id = @id'];
    const bind = { id: row.id, limit: limit + 1 };
    if (cursor) {
      where.push('(created_at < @cc OR (created_at = @cc AND id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(`SELECT * FROM channel_updates WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT @limit`)
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      channelId: row.id,
      items: page.map((u) => ({ id: u.id, channelId: u.channel_id, text: u.text, createdAt: u.created_at })),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** POST /channels/:id/updates - owner broadcasts to subscribers. */
router.post(
  '/channels/:id/updates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findChannel(req.params.id);
    assertOwner(row, req.user.id);
    // Validate the trimmed text: a body of spaces trims to '' and must be a 400,
    // not an empty update stored and broadcast to subscribers.
    const raw = assertValid(s.object({ text: s.string({ min: 1, max: 4000, trim: false }) }), req.body || {});
    const trimmed = raw.text.trim();
    if (!trimmed) {
      throw ApiError.validation('An update cannot be empty', [{ path: 'text', message: 'is blank' }]);
    }
    const body = { text: trimmed };
    const update = {
      id: crypto.randomUUID(),
      channel_id: row.id,
      text: body.text.trim(),
      created_at: new Date().toISOString(),
    };
    db.prepare('INSERT INTO channel_updates (id, channel_id, text, created_at) VALUES (@id, @channel_id, @text, @created_at)').run(update);
    for (const sub of db.prepare('SELECT user_id FROM channel_subs WHERE channel_id = ?').all(row.id)) {
      notify({ userId: sub.user_id, actorId: req.user.id, type: 'channel_update' });
    }
    res.status(201).json({ update: { id: update.id, channelId: row.id, text: update.text, createdAt: update.created_at } });
  })
);

module.exports = router;
