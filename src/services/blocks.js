'use strict';

/**
 * Blocking.
 *
 * One row per direction (blocker -> blocked), but every read treats the
 * relation as mutual: if either side blocked, neither sees the other's posts,
 * neither can follow, like, comment, message or friend-request the other, and
 * notifications between them are dropped.
 *
 * Blocking also removes the friendship and cancels pending requests both ways.
 * Unblocking does not restore either: the request rows stay cancelled.
 */

const db = require('../db');
const { ApiError } = require('../utils/errors');

const selectBlock = db.prepare('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?');

function hasBlocked(blockerId, blockedId) {
  return !!selectBlock.get(blockerId, blockedId);
}

/** True when either side blocked the other. */
function isBlockedEither(a, b) {
  if (!a || !b) return false;
  return hasBlocked(a, b) || hasBlocked(b, a);
}

/** Everyone the viewer must not see and must not be seen by. */
function hiddenIdsFor(viewerId) {
  return db
    .prepare(
      `SELECT blocked_id AS id FROM blocks WHERE blocker_id = @me
       UNION
       SELECT blocker_id AS id FROM blocks WHERE blocked_id = @me`
    )
    .all({ me: viewerId })
    .map((row) => row.id);
}

/**
 * SQL fragment that hides blocked users from ANY list keyed on a user column.
 *
 * The rule is not "check the owner": once a third person is in a container, a
 * check at the owner boundary stops holding and a blocked person reappears in a
 * roster, a member list or a match list. So every list of other people filters
 * where the rows are selected, through this one fragment.
 *
 * `key` exists so two filters can share a query without colliding on the bound
 * parameter name.
 */
function userExclusion(viewerId, column, key = 'blockViewer') {
  if (!viewerId) return { sql: '1 = 1', params: {} };
  return {
    sql: `${column} NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @${key})
      AND ${column} NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @${key})`,
    params: { [key]: viewerId },
  };
}

/** SQL fragment + params that hide those users from a post query. */
function postVisibilityFilter(viewerId) {
  return {
    sql: 'p.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND p.user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)',
    params: { me: viewerId },
  };
}

/**
 * A block is answered as "not found" everywhere, never "forbidden": a 403 tells
 * the blocked person they were blocked, which is information they do not get to
 * have. Callers pass their own message so the response reads like a missing row.
 */
function assertNotBlocked(a, b, message) {
  if (isBlockedEither(a, b)) {
    throw ApiError.notFound(message || 'Not found', 'NOT_FOUND');
  }
}

const blockTx = db.transaction((blockerId, blockedId) => {
  const now = new Date().toISOString();
  db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(
    blockerId,
    blockedId,
    now
  );

  const pairKey = [blockerId, blockedId].sort().join(':');

  // The friendship and any pending request in either direction stop existing.
  const cancelled = db
    .prepare(
      "UPDATE friend_requests SET status = 'cancelled', responded_at = ? WHERE pair_key = ? AND status IN ('pending', 'accepted')"
    )
    .run(now, pairKey);

  // Following stops in both directions too.
  const follows = db
    .prepare(
      'DELETE FROM follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)'
    )
    .run(blockerId, blockedId, blockedId, blockerId);

  return { cancelledRequests: cancelled.changes, removedFollows: follows.changes };
});

function block(blockerId, blockedId) {
  if (blockerId === blockedId) {
    throw ApiError.badRequest('You cannot block yourself', [{ path: 'id', message: 'is your own account' }]);
  }
  return blockTx(blockerId, blockedId);
}

function unblock(blockerId, blockedId) {
  const info = db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(blockerId, blockedId);
  return info.changes > 0;
}

function listBlocked(viewerId, { limit, cursor }) {
  const bind = { me: viewerId, limit: limit + 1 };
  let cursorClause = '';
  if (cursor) {
    cursorClause = 'AND (b.created_at < @cc OR (b.created_at = @cc AND u.id < @ci))';
    bind.cc = cursor.c;
    bind.ci = cursor.i;
  }

  const rows = db
    .prepare(
      `SELECT u.*, b.created_at AS blocked_at
       FROM blocks b JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = @me ${cursorClause}
       ORDER BY b.created_at DESC, u.id DESC
       LIMIT @limit`
    )
    .all(bind);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  return {
    rows: page,
    nextCursor: hasMore && last ? { c: last.blocked_at, i: last.id } : null,
    total: db.prepare('SELECT COUNT(*) AS n FROM blocks WHERE blocker_id = ?').get(viewerId).n,
  };
}

module.exports = {
  userExclusion,
  hasBlocked,
  isBlockedEither,
  hiddenIdsFor,
  postVisibilityFilter,
  assertNotBlocked,
  block,
  unblock,
  listBlocked,
};
