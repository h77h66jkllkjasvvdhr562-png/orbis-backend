'use strict';

/**
 * Friendship helpers.
 *
 * A friendship is derived from friend_requests: it exists while a row for the
 * pair has status 'accepted'. pair_key (the two ids sorted) makes the relation
 * direction-independent, and partial unique indexes in db.js guarantee there is
 * at most one pending request and at most one accepted friendship per pair.
 */

const crypto = require('crypto');
const db = require('../db');
const config = require('../config');
const { ApiError } = require('../utils/errors');

function pairKey(a, b) {
  return [a, b].sort().join(':');
}

const selectAccepted = db.prepare(
  "SELECT * FROM friend_requests WHERE pair_key = ? AND status = 'accepted'"
);
const selectPending = db.prepare(
  "SELECT * FROM friend_requests WHERE pair_key = ? AND status = 'pending'"
);

function areFriends(a, b) {
  if (!a || !b || a === b) return false;
  return !!selectAccepted.get(pairKey(a, b));
}

/**
 * How the viewer currently relates to another user:
 * 'self' | 'friends' | 'request_sent' | 'request_received' | 'none'
 */
function relationship(viewerId, otherId) {
  if (!viewerId || !otherId) return 'none';
  if (viewerId === otherId) return 'self';
  if (selectAccepted.get(pairKey(viewerId, otherId))) return 'friends';
  const pending = selectPending.get(pairKey(viewerId, otherId));
  if (pending) return pending.requester_id === viewerId ? 'request_sent' : 'request_received';
  return 'none';
}

/** Ids of everyone the user is mutually friends with. */
function friendIdsOf(userId) {
  return db
    .prepare(
      `SELECT CASE WHEN requester_id = @id THEN addressee_id ELSE requester_id END AS friend_id
       FROM friend_requests
       WHERE status = 'accepted' AND (requester_id = @id OR addressee_id = @id)`
    )
    .all({ id: userId })
    .map((row) => row.friend_id);
}

/** Throw 429 when the user has sent too many requests inside the window. */
function assertRequestBudget(userId) {
  const limit = config.friendRequestsPerHour;
  if (!limit || limit <= 0) return;

  const windowStart = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n, MIN(created_at) AS oldest
       FROM friend_requests
       WHERE requester_id = ? AND created_at >= ?`
    )
    .get(userId, windowStart);

  if (row.n >= limit) {
    const oldest = row.oldest ? new Date(row.oldest).getTime() : Date.now();
    const retryAfterSeconds = Math.max(1, Math.round((oldest + 60 * 60 * 1000 - Date.now()) / 1000));
    throw new ApiError(
      429,
      'FRIEND_REQUEST_RATE_LIMITED',
      `You have sent ${row.n} friend requests in the last hour (limit ${limit}). Try again later.`,
      undefined,
      { limit, windowMinutes: 60, retryAfterSeconds }
    );
  }
}

const insertRequest = db.prepare(`
  INSERT INTO friend_requests (id, requester_id, addressee_id, pair_key, status, created_at, responded_at)
  VALUES (@id, @requester_id, @addressee_id, @pair_key, 'pending', @created_at, NULL)
`);

/**
 * Create a pending request. Throws 409 for self-requests, existing friendships,
 * duplicate requests and crossed requests (the other side already asked you).
 */
function createRequest(requesterId, addresseeId) {
  if (requesterId === addresseeId) {
    throw ApiError.badRequest('You cannot send a friend request to yourself', [
      { path: 'userId', message: 'is your own account' },
    ]);
  }

  const key = pairKey(requesterId, addresseeId);

  if (selectAccepted.get(key)) {
    throw new ApiError(409, 'ALREADY_FRIENDS', 'You are already friends with this user.');
  }

  const pending = selectPending.get(key);
  if (pending) {
    if (pending.requester_id === addresseeId) {
      // They asked first: accept instead of creating a second request.
      throw new ApiError(
        409,
        'CROSSED_REQUEST',
        'This user already sent you a friend request. Accept it instead of sending your own.',
        undefined,
        { requestId: pending.id }
      );
    }
    throw new ApiError(
      409,
      'REQUEST_ALREADY_PENDING',
      'You already have a pending friend request with this user.',
      undefined,
      { requestId: pending.id }
    );
  }

  const row = {
    id: crypto.randomUUID(),
    requester_id: requesterId,
    addressee_id: addresseeId,
    pair_key: key,
    created_at: new Date().toISOString(),
  };
  insertRequest.run(row);
  return row;
}

module.exports = {
  pairKey,
  areFriends,
  relationship,
  friendIdsOf,
  assertRequestBudget,
  createRequest,
};
