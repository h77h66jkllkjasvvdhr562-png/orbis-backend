'use strict';

/**
 * Events - PROVISIONAL.
 *
 * Designed from `events` and `event_rsvps` plus the priority line: organise
 * occasions, invite people, see who is coming.
 *
 * There is no invites table in the spec, so there is no invite route. RSVP is
 * open to anyone who can see the event, and the host is told when someone
 * answers. `event_time` is stored as ISO-8601 UTC (the column is TEXT).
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

const STATUSES = ['going', 'interested', 'declined'];

const selectEvent = db.prepare('SELECT * FROM events WHERE id = ?');
const countByStatus = db.prepare('SELECT status, COUNT(*) AS n FROM event_rsvps WHERE event_id = ? GROUP BY status');
const selectRsvp = db.prepare('SELECT status FROM event_rsvps WHERE event_id = ? AND user_id = ?');

function counts(eventId) {
  const out = { going: 0, interested: 0, declined: 0 };
  for (const row of countByStatus.all(eventId)) out[row.status] = row.n;
  return out;
}

function eventJson(row, viewerId) {
  const mine = viewerId ? selectRsvp.get(row.id, viewerId) : null;
  return {
    id: row.id,
    title: row.title,
    hostId: row.host_id,
    eventTime: row.event_time,
    location: row.location,
    isOnline: !!row.is_online,
    counts: counts(row.id),
    myRsvp: mine ? mine.status : null,
  };
}

function findEvent(id) {
  const row = selectEvent.get(id);
  if (!row) throw ApiError.notFound('No such event', 'EVENT_NOT_FOUND');
  return row;
}

function assertHost(row, userId) {
  if (row.host_id !== userId) {
    throw ApiError.forbidden('Only the host can change this event', 'NOT_EVENT_HOST');
  }
}

const eventTime = s.string({ min: 1, max: 40 });

const createSchema = s.object({
  title: s.string({ min: 1, max: 120 }),
  eventTime,
  location: s.optional(s.string({ max: 120 })),
  isOnline: s.optional(s.boolean()),
});

const updateSchema = s.object({
  title: s.optional(s.string({ min: 1, max: 120 })),
  eventTime: s.optional(eventTime),
  location: s.optional(s.string({ max: 120 })),
  isOnline: s.optional(s.boolean()),
});

/** Accepts an ISO-8601 string or a date, and stores UTC. */
function normaliseTime(value) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw ApiError.validation('eventTime is not a valid date', [
      { path: 'eventTime', message: 'use ISO-8601, for example 2027-03-14T18:30:00Z' },
    ]);
  }
  return parsed.toISOString();
}

/** POST /events */
router.post(
  '/events',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const isOnline = body.isOnline === undefined ? !body.location || body.location === 'online' : body.isOnline;
    const row = {
      id: crypto.randomUUID(),
      title: body.title.trim(),
      host_id: req.user.id,
      event_time: normaliseTime(body.eventTime),
      location: (body.location || (isOnline ? 'online' : '')).trim() || 'online',
      is_online: isOnline ? 1 : 0,
    };
    db.prepare(
      'INSERT INTO events (id, title, host_id, event_time, location, is_online) VALUES (@id, @title, @host_id, @event_time, @location, @is_online)'
    ).run(row);
    res.status(201).json({ event: eventJson(row, req.user.id) });
  })
);

/** GET /events?upcoming=1&mine=1&cursor=&limit= */
router.get(
  '/events',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const upcoming = req.query.upcoming === '1' || req.query.upcoming === 'true';
    const mine = req.query.mine === '1' || req.query.mine === 'true';

    const where = [];
    const bind = { limit: limit + 1, me: viewerId };

    if (mine) {
      if (!viewerId) throw ApiError.unauthorized('Sign in to list your events');
      where.push('(e.host_id = @me OR EXISTS (SELECT 1 FROM event_rsvps r WHERE r.event_id = e.id AND r.user_id = @me))');
    }
    if (upcoming) {
      where.push('e.event_time >= @now');
      bind.now = new Date().toISOString();
    }
    if (viewerId) {
      where.push(
        'e.host_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND e.host_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(e.event_time > @cursorTime OR (e.event_time = @cursorTime AND e.id > @cursorId))');
      bind.cursorTime = cursor.t;
      bind.cursorId = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT e.* FROM events e ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY e.event_time ASC, e.id ASC LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => eventJson(row, viewerId)),
      nextCursor: hasMore && last ? encodeCursor({ t: last.event_time, i: last.id }) : null,
    });
  })
);

/** GET /events/:id */
router.get(
  '/events/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findEvent(req.params.id);
    if (req.user) {
      // Same rule as the feed: a blocked pair does not see each other's events.
      blocks.assertNotBlocked(req.user.id, row.host_id);
    }
    res.json({ event: eventJson(row, req.user ? req.user.id : null) });
  })
);

/** PATCH /events/:id - host only. */
router.patch(
  '/events/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findEvent(req.params.id);
    assertHost(row, req.user.id);
    const body = assertValid(updateSchema, req.body || {});

    const next = {
      title: body.title === undefined ? row.title : body.title.trim(),
      event_time: body.eventTime === undefined ? row.event_time : normaliseTime(body.eventTime),
      location: body.location === undefined ? row.location : body.location.trim() || 'online',
      is_online: body.isOnline === undefined ? row.is_online : body.isOnline ? 1 : 0,
    };
    db.prepare('UPDATE events SET title = ?, event_time = ?, location = ?, is_online = ? WHERE id = ?').run(
      next.title,
      next.event_time,
      next.location,
      next.is_online,
      row.id
    );
    res.json({ event: eventJson(selectEvent.get(row.id), req.user.id) });
  })
);

/** DELETE /events/:id - host only. RSVPs go with it. */
router.delete(
  '/events/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findEvent(req.params.id);
    assertHost(row, req.user.id);
    const rsvps = db.prepare('SELECT COUNT(*) AS n FROM event_rsvps WHERE event_id = ?').get(row.id).n;
    db.prepare('DELETE FROM events WHERE id = ?').run(row.id);
    res.json({ deleted: true, eventId: row.id, rsvpsDeleted: rsvps });
  })
);

/** POST /events/:id/rsvp - upsert, any signed-in user who can see the event. */
router.post(
  '/events/:id/rsvp',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findEvent(req.params.id);
    blocks.assertNotBlocked(req.user.id, row.host_id);
    const body = assertValid(
      s.object({ status: s.oneOf(STATUSES) }),
      req.body || {}
    );
    const previous = selectRsvp.get(row.id, req.user.id);
    db.prepare(
      `INSERT INTO event_rsvps (event_id, user_id, status) VALUES (?, ?, ?)
       ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status`
    ).run(row.id, req.user.id, body.status);

    if (!previous) {
      notify({ userId: row.host_id, actorId: req.user.id, type: 'event_rsvp' });
    }
    res.json({ myRsvp: body.status, counts: counts(row.id), eventId: row.id });
  })
);

/** DELETE /events/:id/rsvp - idempotent. */
router.delete(
  '/events/:id/rsvp',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findEvent(req.params.id);
    const info = db.prepare('DELETE FROM event_rsvps WHERE event_id = ? AND user_id = ?').run(row.id, req.user.id);
    res.json({ myRsvp: null, removed: info.changes > 0, counts: counts(row.id), eventId: row.id });
  })
);

/** GET /events/:id/attendees?status= */
router.get(
  '/events/:id/attendees',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findEvent(req.params.id);
    if (req.user) {
      blocks.assertNotBlocked(req.user.id, row.host_id);
    }
    const limit = parseLimit(req.query.limit);
    const status = STATUSES.includes(req.query.status) ? req.query.status : 'going';
    const after = req.query.cursor ? decodeCursor(req.query.cursor) : null;

    const bind = { eventId: row.id, status, limit: limit + 1 };
    let sql = `SELECT r.rowid AS rid, r.status, u.id, u.username, u.display_name, u.avatar_url
               FROM event_rsvps r JOIN users u ON u.id = r.user_id
               WHERE r.event_id = @eventId AND r.status = @status`;
    if (after) {
      sql += ' AND r.rowid > @after';
      bind.after = after.r;
    }
    sql += ' ORDER BY r.rowid ASC LIMIT @limit';

    const rows = db.prepare(sql).all(bind);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      eventId: row.id,
      status,
      items: page.map((item) => ({
        status: item.status,
        user: { id: item.id, username: item.username, displayName: item.display_name, avatarUrl: item.avatar_url },
      })),
      nextCursor: hasMore && last ? encodeCursor({ r: last.rid }) : null,
    });
  })
);

module.exports = router;
