'use strict';

/**
 * Places - PROVISIONAL.
 *
 * Designed from the `places` table: a name, a category and coordinates. The spec
 * file gives no behaviour, so this is the smallest honest thing: create a place,
 * find places near a point or by name, read one, and let its creator correct or
 * remove it. Nothing here ranks places or writes reviews, because the tables do
 * not describe reviews.
 *
 * Distance is computed with the haversine formula over the stored coordinates.
 * SQLite has no trig functions here, so the bounding box is filtered in SQL and
 * the exact distance in JS.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const blocks = require('../services/blocks');

const router = express.Router();

const CATEGORIES = ['restaurant', 'cafe', 'shop', 'service', 'park', 'other'];

const selectPlace = db.prepare('SELECT * FROM places WHERE id = ?');
const selectUser = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?');

function userJson(id) {
  const row = selectUser.get(id);
  return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
}

function placeJson(row, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    lat: row.lat,
    lng: row.lng,
    createdBy: row.created_by ? userJson(row.created_by) : null,
    createdAt: row.created_at,
    ...extra,
  };
}

function findPlace(id) {
  const row = selectPlace.get(id);
  if (!row) throw ApiError.notFound('No such place', 'PLACE_NOT_FOUND');
  return row;
}

/** Metres between two coordinates. */
function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

/** POST /places */
router.post(
  '/places',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(
      s.object({
        name: s.string({ min: 1, max: 120 }),
        category: s.optional(s.oneOf(CATEGORIES)),
        lat: s.number({ min: -90, max: 90 }),
        lng: s.number({ min: -180, max: 180 }),
      }),
      req.body || {}
    );
    const row = {
      id: crypto.randomUUID(),
      name: body.name.trim(),
      category: body.category || 'restaurant',
      lat: body.lat,
      lng: body.lng,
      created_by: req.user.id,
      created_at: new Date().toISOString(),
    };
    db.prepare(
      'INSERT INTO places (id, name, category, lat, lng, created_by, created_at) VALUES (@id, @name, @category, @lat, @lng, @created_by, @created_at)'
    ).run(row);
    res.status(201).json({ place: placeJson(row) });
  })
);

/**
 * GET /places?q=&category=&near=lat,lng&radiusM=&cursor=&limit=
 *
 * `near` needs both `near` and a `radiusM` (metres, default 2000, max 50000); the
 * box is filtered in SQL and the exact distance computed in JS, so `distanceM` in
 * the response is a real distance, not a box corner.
 */
router.get(
  '/places',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const where = [];
    const bind = { limit: limit + 1 };

    if (req.query.q) {
      where.push('name LIKE @q');
      bind.q = `%${String(req.query.q)}%`;
    }
    if (req.query.category) {
      if (!CATEGORIES.includes(req.query.category)) {
        throw ApiError.validation('Unknown category', [{ path: 'category', message: `one of ${CATEGORIES.join(', ')}` }]);
      }
      where.push('category = @category');
      bind.category = req.query.category;
    }

    let origin = null;
    if (req.query.near) {
      const [lat, lng] = String(req.query.near).split(',').map(Number);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        throw ApiError.validation('near must be "lat,lng"', [{ path: 'near', message: 'for example 30.0444,31.2357' }]);
      }
      const radiusM = Math.min(Number(req.query.radiusM || 2000), 50000);
      const dLat = radiusM / 111320;
      const dLng = radiusM / (111320 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
      where.push('lat BETWEEN @minLat AND @maxLat AND lng BETWEEN @minLng AND @maxLng');
      Object.assign(bind, { minLat: lat - dLat, maxLat: lat + dLat, minLng: lng - dLng, maxLng: lng + dLng });
      origin = { lat, lng, radiusM };
    }

    if (cursor) {
      where.push('(created_at < @cc OR (created_at = @cc AND id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    // With `near`, the radius filter runs before the page is cut. Filtering after
    // slicing returned short pages with a cursor pointing past real matches.
    const rows = origin
      ? db
          .prepare(`SELECT * FROM places ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT 500`)
          .all(bind)
      : db
          .prepare(`SELECT * FROM places ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT @limit`)
          .all(bind);

    let page = origin
      ? rows
          .map((row) => ({ ...row, distanceM: distanceMeters(origin.lat, origin.lng, row.lat, row.lng) }))
          .filter((row) => row.distanceM <= origin.radiusM)
          .sort((a, b) => a.distanceM - b.distanceM)
          .slice(0, limit)
      : rows.slice(0, limit);

    const hasMore = origin ? rows.length === 500 : rows.length > limit;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => placeJson(row, row.distanceM !== undefined ? { distanceM: row.distanceM } : {})),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /places/:id */
router.get(
  '/places/:id',
  asyncHandler(async (req, res) => {
    res.json({ place: placeJson(findPlace(req.params.id)) });
  })
);

/** PATCH /places/:id - the creator corrects it. */
router.patch(
  '/places/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPlace(req.params.id);
    if (row.created_by !== req.user.id) {
      throw ApiError.forbidden('Only the creator can change that place', 'NOT_PLACE_CREATOR');
    }
    const body = assertValid(
      s.object({
        name: s.optional(s.string({ min: 1, max: 120 })),
        category: s.optional(s.oneOf(CATEGORIES)),
        lat: s.optional(s.number({ min: -90, max: 90 })),
        lng: s.optional(s.number({ min: -180, max: 180 })),
      }),
      req.body || {}
    );
    db.prepare('UPDATE places SET name = ?, category = ?, lat = ?, lng = ? WHERE id = ?').run(
      body.name ? body.name.trim() : row.name,
      body.category || row.category,
      body.lat !== undefined ? body.lat : row.lat,
      body.lng !== undefined ? body.lng : row.lng,
      row.id
    );
    res.json({ place: placeJson(selectPlace.get(row.id)) });
  })
);

/** DELETE /places/:id - the creator only. Posts that referenced it keep their text. */
router.delete(
  '/places/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findPlace(req.params.id);
    if (row.created_by !== req.user.id) {
      throw ApiError.forbidden('Only the creator can remove that place', 'NOT_PLACE_CREATOR');
    }
    const posts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE place_id = ?').get(row.id).n;
    db.prepare('DELETE FROM places WHERE id = ?').run(row.id);
    res.json({ deleted: true, placeId: row.id, postsDetached: posts });
  })
);

module.exports = router;
