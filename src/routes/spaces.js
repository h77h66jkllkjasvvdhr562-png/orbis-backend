'use strict';

/**
 * Spaces - PROVISIONAL, metadata only.
 *
 * Designed from `spaces` and `space_participants`. Like Live, this carries the
 * room, the roster and the roles; it carries no audio. Every response says
 * `"transport": "none"` so a client cannot mistake it for a player.
 *
 * Roles: joining makes you a listener. Only the host promotes a speaker, because
 * the file's role column implies host control and nobody self-promotes into a
 * conversation other people are listening to.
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

const selectSpace = db.prepare('SELECT * FROM spaces WHERE id = ?');
const selectParticipant = db.prepare('SELECT * FROM space_participants WHERE space_id = ? AND user_id = ?');
const countRoles = db.prepare('SELECT role, COUNT(*) AS n FROM space_participants WHERE space_id = ? GROUP BY role');
const selectUser = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?');
const selectByHandle = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE username = ? COLLATE NOCASE');

function userJson(id) {
  const row = selectUser.get(id);
  return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
}

function roleCounts(spaceId) {
  const out = { host: 0, speaker: 0, listener: 0 };
  for (const row of countRoles.all(spaceId)) out[row.role] = row.n;
  return out;
}

function spaceJson(row, extra = {}) {
  return {
    id: row.id,
    title: row.title,
    hostId: row.host_id,
    host: userJson(row.host_id),
    status: row.status,
    scheduledFor: row.scheduled_for || null,
    createdAt: row.created_at,
    roles: roleCounts(row.id),
    transport: 'none',
    ...extra,
  };
}

function findSpace(id) {
  const row = selectSpace.get(id);
  if (!row) throw ApiError.notFound('No such space', 'SPACE_NOT_FOUND');
  return row;
}

function assertHost(row, userId) {
  if (row.host_id !== userId) {
    throw ApiError.forbidden('Only the host can do that', 'NOT_SPACE_HOST');
  }
}

function resolveUser(handle) {
  const row = selectUser.get(handle) || selectByHandle.get(handle);
  if (!row) throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
  return row;
}

/** POST /spaces */
router.post(
  '/spaces',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(
      s.object({
        title: s.string({ min: 1, max: 120 }),
        scheduledFor: s.optional(s.string({ max: 40 })),
      }),
      req.body || {}
    );

    const scheduled = body.scheduledFor ? new Date(body.scheduledFor) : null;
    if (body.scheduledFor && Number.isNaN(scheduled.getTime())) {
      throw ApiError.validation('scheduledFor is not a valid date', [
        { path: 'scheduledFor', message: 'use ISO-8601, for example 2027-03-14T18:30:00Z' },
      ]);
    }

    const row = {
      id: crypto.randomUUID(),
      title: body.title.trim(),
      host_id: req.user.id,
      status: scheduled ? 'scheduled' : 'live',
      scheduled_for: scheduled ? scheduled.toISOString() : '',
      created_at: new Date().toISOString(),
    };
    const tx = db.transaction(() => {
      db.prepare(
        'INSERT INTO spaces (id, title, host_id, status, scheduled_for, created_at) VALUES (@id, @title, @host_id, @status, @scheduled_for, @created_at)'
      ).run(row);
      db.prepare('INSERT INTO space_participants (space_id, user_id, role) VALUES (?, ?, ?)').run(row.id, req.user.id, 'host');
    });
    tx();
    res.status(201).json({ space: spaceJson(row) });
  })
);

/** GET /spaces?status=live|scheduled|ended&cursor=&limit= */
router.get(
  '/spaces',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const status = ['live', 'scheduled', 'ended'].includes(req.query.status) ? req.query.status : 'live';

    const where = ['sp.status = @status'];
    const bind = { status, limit: limit + 1, me: viewerId };
    if (viewerId) {
      where.push(
        'sp.host_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND sp.host_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(sp.created_at < @cc OR (sp.created_at = @cc AND sp.id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(`SELECT sp.* FROM spaces sp WHERE ${where.join(' AND ')} ORDER BY sp.created_at DESC, sp.id DESC LIMIT @limit`)
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      status,
      items: page.map((row) => spaceJson(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /spaces/:id - the room and its roster by role. */
router.get(
  '/spaces/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findSpace(req.params.id);
    if (req.user) blocks.assertNotBlocked(req.user.id, row.host_id);

    // A block between two listeners has nothing to do with the host, so the
    // roster is filtered where it is selected, not at the host boundary.
    const exclusion = blocks.userExclusion(req.user ? req.user.id : null, 'user_id');
    const participants = db
      .prepare(
        `SELECT user_id, role FROM space_participants
          WHERE space_id = @spaceId AND ${exclusion.sql}
          ORDER BY rowid ASC`
      )
      .all({ spaceId: row.id, ...exclusion.params })
      .map((p) => ({ role: p.role, user: userJson(p.user_id) }))
      .filter((p) => p.user);

    res.json({ space: spaceJson(row, { participants }) });
  })
);

/** POST /spaces/:id/join - joining is as a listener. */
router.post(
  '/spaces/:id/join',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findSpace(req.params.id);
    blocks.assertNotBlocked(req.user.id, row.host_id);
    if (row.status === 'ended') {
      throw ApiError.badRequest('This space has ended', [{ path: 'spaceId', message: 'the space has ended' }]);
    }
    db.prepare('INSERT OR IGNORE INTO space_participants (space_id, user_id, role) VALUES (?, ?, ?)').run(row.id, req.user.id, 'listener');
    const mine = selectParticipant.get(row.id, req.user.id);
    res.json({ spaceId: row.id, role: mine.role, roles: roleCounts(row.id) });
  })
);

/** POST /spaces/:id/leave - the host cannot leave, they end it. */
router.post(
  '/spaces/:id/leave',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findSpace(req.params.id);
    blocks.assertNotBlocked(req.user.id, row.host_id);
    if (row.host_id === req.user.id) {
      throw ApiError.forbidden('The host cannot leave their own space. End it instead.', 'HOST_CANNOT_LEAVE');
    }
    const info = db.prepare('DELETE FROM space_participants WHERE space_id = ? AND user_id = ?').run(row.id, req.user.id);
    res.json({ left: info.changes > 0, spaceId: row.id, roles: roleCounts(row.id) });
  })
);

/** PATCH /spaces/:id/participants/:userId - host promotes or demotes. */
router.patch(
  '/spaces/:id/participants/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findSpace(req.params.id);
    assertHost(row, req.user.id);
    const user = resolveUser(req.params.userId);
    // The host cannot reach a person they blocked, and a blocked person cannot
    // be promoted into the room's speaking list.
    blocks.assertNotBlocked(req.user.id, user.id);
    blocks.assertNotBlocked(user.id, row.host_id);
    const body = assertValid(s.object({ role: s.oneOf(['speaker', 'listener']) }), req.body || {});

    if (user.id === row.host_id) {
      throw ApiError.badRequest('The host already has the host role', [{ path: 'userId', message: 'is the host' }]);
    }
    const participant = selectParticipant.get(row.id, user.id);
    if (!participant) throw ApiError.notFound('That user is not in this space', 'NOT_IN_SPACE');

    db.prepare('UPDATE space_participants SET role = ? WHERE space_id = ? AND user_id = ?').run(body.role, row.id, user.id);
    if (body.role === 'speaker') {
      notify({ userId: user.id, actorId: req.user.id, type: 'space_speaker' });
    }
    res.json({ spaceId: row.id, userId: user.id, role: body.role, roles: roleCounts(row.id) });
  })
);

/** POST /spaces/:id/end - host only, idempotent. */
router.post(
  '/spaces/:id/end',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findSpace(req.params.id);
    assertHost(row, req.user.id);
    if (row.status !== 'ended') {
      db.prepare("UPDATE spaces SET status = 'ended' WHERE id = ?").run(row.id);
    }
    res.json({ space: spaceJson(selectSpace.get(row.id)) });
  })
);

module.exports = router;
