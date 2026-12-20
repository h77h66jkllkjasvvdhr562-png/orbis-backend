'use strict';

/**
 * Friendship: requests, accept/decline/cancel, unfriend, friends list.
 * Follow is a separate one-way relation and stays as it is; friendship is
 * mutual and is the primary relation in the app.
 */

const express = require('express');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const friends = require('../services/friends');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const { notify } = require('../utils/notify');

const router = express.Router();

const selectUser = db.prepare('SELECT * FROM users WHERE id = ?');
const selectByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');
const selectRequest = db.prepare('SELECT * FROM friend_requests WHERE id = ?');

const REQUEST_SELECT = `
  SELECT fr.*,
         req.id AS req_id, req.username AS req_username, req.display_name AS req_display_name, req.avatar_url AS req_avatar_url,
         adr.id AS adr_id, adr.username AS adr_username, adr.display_name AS adr_display_name, adr.avatar_url AS adr_avatar_url
  FROM friend_requests fr
  JOIN users req ON req.id = fr.requester_id
  JOIN users adr ON adr.id = fr.addressee_id
`;

function requestJson(row, viewerId) {
  const incoming = row.addressee_id === viewerId;
  const other = incoming
    ? { id: row.req_id, username: row.req_username, displayName: row.req_display_name, avatarUrl: row.req_avatar_url }
    : { id: row.adr_id, username: row.adr_username, displayName: row.adr_display_name, avatarUrl: row.adr_avatar_url };
  return {
    id: row.id,
    status: row.status,
    direction: incoming ? 'incoming' : 'outgoing',
    createdAt: row.created_at,
    respondedAt: row.responded_at,
    requester: {
      id: row.req_id,
      username: row.req_username,
      displayName: row.req_display_name,
      avatarUrl: row.req_avatar_url,
    },
    addressee: {
      id: row.adr_id,
      username: row.adr_username,
      displayName: row.adr_display_name,
      avatarUrl: row.adr_avatar_url,
    },
    user: other,
  };
}

const sendSchema = s.object({
  userId: s.optional(s.string({ min: 1, max: 64 })),
  username: s.optional(s.username()),
});

/** POST /friends/requests - send a request by user id or username. */
router.post(
  '/friends/requests',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(sendSchema, req.body || {});
    if (!body.userId && !body.username) {
      throw ApiError.validation('Tell us who to add', [
        { path: 'userId', message: 'provide userId or username' },
      ]);
    }

    const target = body.userId ? selectUser.get(body.userId) : selectByUsername.get(body.username);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');

    // Blocking beats everything: no request in either direction.
    blocks.assertNotBlocked(req.user.id, target.id, 'You cannot send a friend request to this user');

    // The target's policy decides whether a stranger may ask at all.
    settings.assertCanFriendRequest(req.user, target);

    friends.assertRequestBudget(req.user.id);
    const created = friends.createRequest(req.user.id, target.id);

    notify({
      userId: target.id,
      actorId: req.user.id,
      type: 'friend_request',
      friendRequestId: created.id,
    });

    const row = db.prepare(`${REQUEST_SELECT} WHERE fr.id = ?`).get(created.id);
    res.status(201).json({ request: requestJson(row, req.user.id) });
  })
);

/**
 * GET /friends/requests - both directions, each paginated with its own cursor.
 * ?limit=20&status=pending&incomingCursor=...&outgoingCursor=...
 */
router.get(
  '/friends/requests',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const status = req.query.status || 'pending';
    const allowedStatuses = ['pending', 'accepted', 'declined', 'cancelled', 'all'];
    if (!allowedStatuses.includes(status)) {
      throw ApiError.badRequest('Invalid status filter', [
        { path: 'status', message: `must be one of: ${allowedStatuses.join(', ')}` },
      ]);
    }

    function page(direction, cursorParam) {
      const cursor = decodeCursor(cursorParam);
      const isIncoming = direction === 'incoming';
      const where = [isIncoming ? 'fr.addressee_id = @me' : 'fr.requester_id = @me'];
      const bind = { me: req.user.id, limit: limit + 1 };

      if (status !== 'all') {
        where.push('fr.status = @status');
        bind.status = status;
      }
      if (cursor) {
        where.push('(fr.created_at < @cc OR (fr.created_at = @cc AND fr.id < @ci))');
        bind.cc = cursor.c;
        bind.ci = cursor.i;
      }

      const rows = db
        .prepare(
          `${REQUEST_SELECT}
           WHERE ${where.join(' AND ')}
           ORDER BY fr.created_at DESC, fr.id DESC
           LIMIT @limit`
        )
        .all(bind);

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const last = items[items.length - 1];
      return {
        items: items.map((row) => requestJson(row, req.user.id)),
        nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
      };
    }

    const pendingIncomingCount = db
      .prepare("SELECT COUNT(*) AS n FROM friend_requests WHERE addressee_id = ? AND status = 'pending'")
      .get(req.user.id).n;

    res.json({
      incoming: page('incoming', req.query.incomingCursor),
      outgoing: page('outgoing', req.query.outgoingCursor),
      pendingIncomingCount,
    });
  })
);

function loadPendingForAction(id, viewerId, role) {
  const row = selectRequest.get(id);
  if (!row) throw ApiError.notFound('Friend request not found', 'FRIEND_REQUEST_NOT_FOUND');
  if (row.status !== 'pending') {
    throw new ApiError(409, 'REQUEST_NOT_PENDING', `This friend request is already ${row.status}.`);
  }
  const expected = role === 'addressee' ? row.addressee_id : row.requester_id;
  if (expected !== viewerId) {
    throw ApiError.forbidden(
      role === 'addressee'
        ? 'Only the person who received this request can answer it'
        : 'Only the person who sent this request can cancel it',
      role === 'addressee' ? 'NOT_ADDRESSEE' : 'NOT_REQUESTER'
    );
  }
  return row;
}

/** POST /friends/requests/:id/accept */
router.post(
  '/friends/requests/:id/accept',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = loadPendingForAction(req.params.id, req.user.id, 'addressee');
    const now = new Date().toISOString();

    db.prepare("UPDATE friend_requests SET status = 'accepted', responded_at = ? WHERE id = ?").run(now, row.id);

    notify({
      userId: row.requester_id,
      actorId: req.user.id,
      type: 'friend_accepted',
      friendRequestId: row.id,
    });

    const accepted = db.prepare(`${REQUEST_SELECT} WHERE fr.id = ?`).get(row.id);
    const friend = selectUser.get(row.requester_id);

    res.json({
      request: requestJson(accepted, req.user.id),
      friend: serialize.publicUser(friend),
    });
  })
);

/** POST /friends/requests/:id/decline */
router.post(
  '/friends/requests/:id/decline',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = loadPendingForAction(req.params.id, req.user.id, 'addressee');
    db.prepare("UPDATE friend_requests SET status = 'declined', responded_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      row.id
    );
    const declined = db.prepare(`${REQUEST_SELECT} WHERE fr.id = ?`).get(row.id);
    res.json({ request: requestJson(declined, req.user.id) });
  })
);

/** DELETE /friends/requests/:id - cancel my own outgoing request. */
router.delete(
  '/friends/requests/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = loadPendingForAction(req.params.id, req.user.id, 'requester');
    db.prepare("UPDATE friend_requests SET status = 'cancelled', responded_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      row.id
    );
    const cancelled = db.prepare(`${REQUEST_SELECT} WHERE fr.id = ?`).get(row.id);
    res.json({ cancelled: true, request: requestJson(cancelled, req.user.id) });
  })
);

/** GET /friends - my friends, newest friendship first. */
router.get(
  '/friends',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const bind = { me: req.user.id, limit: limit + 1 };
    let cursorClause = '';
    if (cursor) {
      cursorClause = 'AND (fr.responded_at < @cc OR (fr.responded_at = @cc AND u.id < @ci))';
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT u.*, fr.responded_at AS friends_since
         FROM friend_requests fr
         JOIN users u ON u.id = CASE WHEN fr.requester_id = @me THEN fr.addressee_id ELSE fr.requester_id END
         WHERE fr.status = 'accepted' AND (fr.requester_id = @me OR fr.addressee_id = @me)
         ${cursorClause}
         ORDER BY fr.responded_at DESC, u.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => serialize.publicUser(row, { friendsSince: row.friends_since })),
      total: db
        .prepare(
          `SELECT COUNT(*) AS n FROM friend_requests
           WHERE status = 'accepted' AND (requester_id = @me OR addressee_id = @me)`
        )
        .get({ me: req.user.id }).n,
      nextCursor: hasMore && last ? encodeCursor({ c: last.friends_since, i: last.id }) : null,
    });
  })
);

/** DELETE /friends/:userId - unfriend. */
router.delete(
  '/friends/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const target = selectUser.get(req.params.userId);
    if (!target) throw ApiError.notFound('User not found', 'USER_NOT_FOUND');

    const accepted = db
      .prepare("SELECT * FROM friend_requests WHERE pair_key = ? AND status = 'accepted'")
      .get(friends.pairKey(req.user.id, target.id));

    if (!accepted) {
      throw ApiError.notFound('You are not friends with this user', 'NOT_FRIENDS');
    }

    db.prepare("UPDATE friend_requests SET status = 'cancelled', responded_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      accepted.id
    );

    res.json({ friends: false, userId: target.id, unfriended: true });
  })
);

module.exports = router;
