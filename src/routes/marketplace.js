'use strict';

/**
 * Marketplace - PROVISIONAL.
 *
 * Designed from `listings` plus the priority line that people buy and sell used
 * goods with ads shown by their area.
 *
 * No money moves here. A listing is a classified ad; the transaction happens
 * between the two people, in the existing messages. There is no phone number in
 * any response and no payment route.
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

const CONDITIONS = ['used', 'new', 'like_new', 'refurbished'];

const selectListing = db.prepare('SELECT * FROM listings WHERE id = ?');

function listingJson(row, extra = {}) {
  return {
    id: row.id,
    title: row.title,
    price: row.price,
    city: row.city,
    condition: row.condition,
    sold: !!row.sold,
    sellerId: row.seller_id,
    createdAt: row.created_at,
    ...extra,
  };
}

function findListing(id) {
  const row = selectListing.get(id);
  if (!row) throw ApiError.notFound('No such listing', 'LISTING_NOT_FOUND');
  return row;
}

function assertSeller(row, userId) {
  if (row.seller_id !== userId) {
    throw ApiError.forbidden('Only the seller can change this listing', 'NOT_LISTING_SELLER');
  }
}

const price = s.number({ min: 0, max: 100000000 });

const createSchema = s.object({
  title: s.string({ min: 1, max: 120 }),
  price,
  city: s.optional(s.string({ max: 60 })),
  condition: s.optional(s.oneOf(CONDITIONS)),
});

const updateSchema = s.object({
  title: s.optional(s.string({ min: 1, max: 120 })),
  price: s.optional(price),
  city: s.optional(s.string({ max: 60 })),
  condition: s.optional(s.oneOf(CONDITIONS)),
});

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** POST /listings */
router.post(
  '/listings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const row = {
      id: crypto.randomUUID(),
      seller_id: req.user.id,
      title: body.title.trim(),
      price: round2(body.price),
      city: (body.city || '').trim(),
      condition: body.condition || 'used',
      sold: 0,
      created_at: new Date().toISOString(),
    };
    db.prepare(
      'INSERT INTO listings (id, seller_id, title, price, city, condition, sold, created_at) VALUES (@id, @seller_id, @title, @price, @city, @condition, @sold, @created_at)'
    ).run(row);
    res.status(201).json({ listing: listingJson(row) });
  })
);

/** GET /listings?q=&city=&minPrice=&maxPrice=&condition=&sold=&cursor=&limit= */
router.get(
  '/listings',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;

    const where = [];
    const bind = { limit: limit + 1, me: viewerId };

    // Sold items are hidden unless asked for explicitly.
    const sold = req.query.sold === '1' || req.query.sold === 'true';
    where.push(sold ? 'l.sold = 1' : 'l.sold = 0');

    if (viewerId) {
      const blockFilter = blocks.postVisibilityFilter(viewerId);
      where.push(
        'l.seller_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND l.seller_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (req.query.q) {
      where.push('l.title LIKE @q');
      bind.q = `%${String(req.query.q).slice(0, 80)}%`;
    }
    if (req.query.city) {
      where.push('l.city = @city');
      bind.city = String(req.query.city).slice(0, 60);
    }
    if (req.query.condition) {
      where.push('l.condition = @condition');
      bind.condition = String(req.query.condition).slice(0, 20);
    }
    if (req.query.minPrice !== undefined && req.query.minPrice !== '') {
      const min = Number(req.query.minPrice);
      if (!Number.isFinite(min) || min < 0) {
        throw ApiError.badRequest('Invalid minPrice', [{ path: 'minPrice', message: 'must be a number >= 0' }]);
      }
      where.push('l.price >= @minPrice');
      bind.minPrice = min;
    }
    if (req.query.maxPrice !== undefined && req.query.maxPrice !== '') {
      const max = Number(req.query.maxPrice);
      if (!Number.isFinite(max) || max < 0) {
        throw ApiError.badRequest('Invalid maxPrice', [{ path: 'maxPrice', message: 'must be a number >= 0' }]);
      }
      where.push('l.price <= @maxPrice');
      bind.maxPrice = max;
    }
    if (cursor) {
      where.push('(l.created_at < @cursorCreatedAt OR (l.created_at = @cursorCreatedAt AND l.id < @cursorId))');
      bind.cursorCreatedAt = cursor.c;
      bind.cursorId = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT l.* FROM listings l WHERE ${where.join(' AND ')} ORDER BY l.created_at DESC, l.id DESC LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => listingJson(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /listings/:id - seller summary, no contact details beyond the username. */
router.get(
  '/listings/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findListing(req.params.id);
    if (req.user) {
      // A block is absolute, including on a single listing.
      blocks.assertNotBlocked(req.user.id, row.seller_id);
    }
    const seller = db
      .prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?')
      .get(row.seller_id);
    res.json({
      listing: listingJson(row, {
        seller: seller
          ? { id: seller.id, username: seller.username, displayName: seller.display_name, avatarUrl: seller.avatar_url }
          : null,
      }),
    });
  })
);

/** PATCH /listings/:id - seller only. */
router.patch(
  '/listings/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findListing(req.params.id);
    assertSeller(row, req.user.id);
    const body = assertValid(updateSchema, req.body || {});

    const next = {
      title: body.title === undefined ? row.title : body.title.trim(),
      price: body.price === undefined ? row.price : round2(body.price),
      city: body.city === undefined ? row.city : body.city.trim(),
      condition: body.condition === undefined ? row.condition : body.condition,
    };
    db.prepare('UPDATE listings SET title = ?, price = ?, city = ?, condition = ? WHERE id = ?').run(
      next.title,
      next.price,
      next.city,
      next.condition,
      row.id
    );
    res.json({ listing: listingJson(selectListing.get(row.id)) });
  })
);

/** POST /listings/:id/sold - seller only, idempotent. */
router.post(
  '/listings/:id/sold',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findListing(req.params.id);
    assertSeller(row, req.user.id);
    const info = db.prepare('UPDATE listings SET sold = 1 WHERE id = ? AND sold = 0').run(row.id);
    res.json({ listing: listingJson(selectListing.get(row.id)), changed: info.changes > 0 });
  })
);

/** DELETE /listings/:id - seller only. */
router.delete(
  '/listings/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findListing(req.params.id);
    assertSeller(row, req.user.id);
    db.prepare('DELETE FROM listings WHERE id = ?').run(row.id);
    res.json({ deleted: true, listingId: row.id });
  })
);

module.exports = router;
