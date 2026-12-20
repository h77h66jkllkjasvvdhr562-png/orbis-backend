'use strict';

/**
 * Shopping - PROVISIONAL.
 *
 * Designed from `products`, `cart`, `orders`, plus one additive table,
 * `order_items`, because `orders` stores only a total and an order that cannot
 * say what was bought or at what price is not an order.
 *
 * NO MONEY MOVES HERE. POST /orders records an order, decrements stock inside a
 * transaction and clears the cart. It charges nothing and integrates no payment
 * provider. Prices are stored as REAL exactly as the spec has them, but every
 * total is computed in integer cents and rounded once, never by accumulating
 * floats.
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

const CURRENCY = 'EGP';

const selectProduct = db.prepare('SELECT * FROM products WHERE id = ?');

function cents(amount) {
  return Math.round(Number(amount) * 100);
}

function fromCents(value) {
  return Math.round(value) / 100;
}

function productJson(row, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    price: row.price,
    stock: row.stock,
    inStock: row.stock > 0,
    sellerId: row.seller_id,
    createdAt: row.created_at,
    ...extra,
  };
}

function findProduct(id) {
  const row = selectProduct.get(id);
  if (!row) throw ApiError.notFound('No such product', 'PRODUCT_NOT_FOUND');
  return row;
}

function assertSeller(row, userId) {
  if (row.seller_id !== userId) {
    throw ApiError.forbidden('Only the seller can change this product', 'NOT_PRODUCT_SELLER');
  }
}

const priceSchema = s.number({ min: 0, max: 100000000 });

/** Recompute a cart from current product rows, in cents. */
function cartFor(userId) {
  const rows = db
    .prepare(
      `SELECT c.product_id, c.qty, p.name, p.price, p.stock, p.seller_id
       FROM cart c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = ? ORDER BY c.added_at ASC, c.product_id ASC`
    )
    .all(userId);

  let totalCents = 0;
  const items = rows.map((row) => {
    const lineCents = cents(row.price) * row.qty;
    totalCents += lineCents;
    return {
      productId: row.product_id,
      name: row.name,
      qty: row.qty,
      unitPrice: row.price,
      lineTotal: fromCents(lineCents),
      available: row.stock >= row.qty,
      sellerId: row.seller_id,
    };
  });

  return { items, total: fromCents(totalCents), currency: CURRENCY };
}

function cartJson(userId) {
  const cart = cartFor(userId);
  return {
    items: cart.items,
    itemCount: cart.items.reduce((sum, item) => sum + item.qty, 0),
    total: cart.total,
    currency: cart.currency,
  };
}

/** POST /products */
router.post(
  '/products',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(
      s.object({
        name: s.string({ min: 1, max: 120 }),
        price: priceSchema,
        stock: s.optional(s.int({ min: 0, max: 1000000 })),
      }),
      req.body || {}
    );
    const row = {
      id: crypto.randomUUID(),
      seller_id: req.user.id,
      name: body.name.trim(),
      price: fromCents(cents(body.price)),
      stock: body.stock === undefined ? 0 : body.stock,
      created_at: new Date().toISOString(),
    };
    db.prepare(
      'INSERT INTO products (id, seller_id, name, price, stock, created_at) VALUES (@id, @seller_id, @name, @price, @stock, @created_at)'
    ).run(row);
    res.status(201).json({ product: productJson(row) });
  })
);

/** GET /products?q=&seller=&cursor=&limit= */
router.get(
  '/products',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;

    const where = [];
    const bind = { limit: limit + 1, me: viewerId };
    if (req.query.q) {
      where.push('p.name LIKE @q');
      bind.q = `%${String(req.query.q).slice(0, 80)}%`;
    }
    if (req.query.seller) {
      where.push('(p.seller_id = @seller OR p.seller_id = (SELECT id FROM users WHERE username = @seller COLLATE NOCASE))');
      bind.seller = String(req.query.seller).slice(0, 60);
    }
    if (viewerId) {
      where.push(
        'p.seller_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND p.seller_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(p.created_at < @cursorCreatedAt OR (p.created_at = @cursorCreatedAt AND p.id < @cursorId))');
      bind.cursorCreatedAt = cursor.c;
      bind.cursorId = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT p.* FROM products p ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY p.created_at DESC, p.id DESC LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => productJson(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /products/:id */
router.get(
  '/products/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findProduct(req.params.id);
    if (req.user) {
      blocks.assertNotBlocked(req.user.id, row.seller_id);
    }
    const seller = db
      .prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?')
      .get(row.seller_id);
    res.json({
      product: productJson(row, {
        seller: seller
          ? { id: seller.id, username: seller.username, displayName: seller.display_name, avatarUrl: seller.avatar_url }
          : null,
      }),
    });
  })
);

/** PATCH /products/:id - seller only. */
router.patch(
  '/products/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findProduct(req.params.id);
    assertSeller(row, req.user.id);
    const body = assertValid(
      s.object({
        name: s.optional(s.string({ min: 1, max: 120 })),
        price: s.optional(priceSchema),
        stock: s.optional(s.int({ min: 0, max: 1000000 })),
      }),
      req.body || {}
    );
    const next = {
      name: body.name === undefined ? row.name : body.name.trim(),
      price: body.price === undefined ? row.price : fromCents(cents(body.price)),
      stock: body.stock === undefined ? row.stock : body.stock,
    };
    db.prepare('UPDATE products SET name = ?, price = ?, stock = ? WHERE id = ?').run(
      next.name,
      next.price,
      next.stock,
      row.id
    );
    res.json({ product: productJson(selectProduct.get(row.id)) });
  })
);

/** DELETE /products/:id - seller only. */
router.delete(
  '/products/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findProduct(req.params.id);
    assertSeller(row, req.user.id);

    // A product that appears on an order is part of someone's purchase record.
    // Deleting it would not corrupt the order (the line stores its own name and
    // price), but it would remove the thing the buyer can point at. Refuse, and
    // say what to do instead.
    const ordered = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE product_id = ?').get(row.id).n;
    if (ordered > 0) {
      throw new ApiError(
        409,
        'PRODUCT_HAS_ORDERS',
        `This product appears on ${ordered} order(s) and cannot be deleted. Set its stock to 0 to stop selling it.`,
        [{ path: 'productId', message: `${ordered} order line(s) reference it` }]
      );
    }

    db.prepare('DELETE FROM products WHERE id = ?').run(row.id);
    res.json({ deleted: true, productId: row.id });
  })
);

/** GET /cart */
router.get(
  '/cart',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ cart: cartJson(req.user.id) });
  })
);

/** POST /cart/items - add or increment. */
router.post(
  '/cart/items',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(
      s.object({ productId: s.string({ min: 1, max: 64 }), qty: s.optional(s.int({ min: 1, max: 99 })) }),
      req.body || {}
    );
    const product = findProduct(body.productId);
    blocks.assertNotBlocked(req.user.id, product.seller_id);
    const qty = body.qty === undefined ? 1 : body.qty;

    db.prepare(
      `INSERT INTO cart (user_id, product_id, qty, added_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, product_id) DO UPDATE SET qty = MIN(cart.qty + excluded.qty, 99)`
    ).run(req.user.id, product.id, qty, new Date().toISOString());

    res.status(201).json({ cart: cartJson(req.user.id) });
  })
);

/** PATCH /cart/items/:productId - set the quantity; 0 removes the line. */
router.patch(
  '/cart/items/:productId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(s.object({ qty: s.int({ min: 0, max: 99 }) }), req.body || {});
    const existing = db
      .prepare('SELECT * FROM cart WHERE user_id = ? AND product_id = ?')
      .get(req.user.id, req.params.productId);
    if (!existing) throw ApiError.notFound('That product is not in your cart', 'CART_ITEM_NOT_FOUND');

    if (body.qty === 0) {
      db.prepare('DELETE FROM cart WHERE user_id = ? AND product_id = ?').run(req.user.id, req.params.productId);
    } else {
      db.prepare('UPDATE cart SET qty = ? WHERE user_id = ? AND product_id = ?').run(
        body.qty,
        req.user.id,
        req.params.productId
      );
    }
    res.json({ cart: cartJson(req.user.id) });
  })
);

/** DELETE /cart/items/:productId - idempotent. */
router.delete(
  '/cart/items/:productId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const info = db.prepare('DELETE FROM cart WHERE user_id = ? AND product_id = ?').run(req.user.id, req.params.productId);
    res.json({ removed: info.changes > 0, cart: cartJson(req.user.id) });
  })
);

/**
 * POST /orders - turn the cart into an order, in one transaction.
 *
 * Stock is decremented with a conditional UPDATE (`WHERE stock >= qty`), so two
 * buyers racing for the last unit cannot both win: the loser's update changes
 * nothing and the whole order rolls back. Prices are snapshotted on the order
 * line, so a later price change does not rewrite history. No payment is taken.
 */
const placeOrder = db.transaction((userId) => {
  const rows = db
    .prepare(
      `SELECT c.product_id, c.qty, p.name, p.price, p.stock, p.seller_id
       FROM cart c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = ? ORDER BY c.added_at ASC, c.product_id ASC`
    )
    .all(userId);

  if (rows.length === 0) {
    throw ApiError.badRequest('Your cart is empty', [{ path: 'cart', message: 'add something before ordering' }]);
  }

  const decrement = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?');
  let totalCents = 0;

  for (const row of rows) {
    const info = decrement.run(row.qty, row.product_id, row.qty);
    if (info.changes === 0) {
      throw new ApiError(409, 'OUT_OF_STOCK', `Not enough stock for "${row.name}". Nothing was ordered.`, [
        { path: row.product_id, message: `only ${row.stock} left` },
      ]);
    }
    totalCents += cents(row.price) * row.qty;
  }

  const order = {
    id: crypto.randomUUID(),
    user_id: userId,
    total: fromCents(totalCents),
    currency: CURRENCY,
    created_at: new Date().toISOString(),
  };
  db.prepare('INSERT INTO orders (id, user_id, total, currency, created_at) VALUES (@id, @user_id, @total, @currency, @created_at)').run(order);

  const insertItem = db.prepare(
    'INSERT INTO order_items (order_id, product_id, name, qty, unit_price) VALUES (?, ?, ?, ?, ?)'
  );
  for (const row of rows) {
    insertItem.run(order.id, row.product_id, row.name, row.qty, row.price);
  }
  db.prepare('DELETE FROM cart WHERE user_id = ?').run(userId);

  return order;
});

function orderJson(row) {
  const items = db
    .prepare('SELECT product_id, name, qty, unit_price FROM order_items WHERE order_id = ? ORDER BY rowid ASC')
    .all(row.id)
    .map((item) => ({
      productId: item.product_id,
      name: item.name,
      qty: item.qty,
      unitPrice: item.unit_price,
      lineTotal: fromCents(cents(item.unit_price) * item.qty),
    }));
  return {
    id: row.id,
    total: row.total,
    currency: row.currency || CURRENCY,
    createdAt: row.created_at,
    items,
    itemCount: items.reduce((sum, item) => sum + item.qty, 0),
    status: 'placed',
    note: 'No payment was taken. This build records orders and does not charge a card.',
  };
}

/** POST /orders */
router.post(
  '/orders',
  requireAuth,
  asyncHandler(async (req, res) => {
    const order = placeOrder(req.user.id);
    // Tell each seller once, after the order commits.
    const sellers = db
      .prepare(
        `SELECT DISTINCT p.seller_id FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?`
      )
      .all(order.id);
    for (const seller of sellers) {
      notify({ userId: seller.seller_id, actorId: req.user.id, type: 'order_placed' });
    }
    res.status(201).json({ order: orderJson(order) });
  })
);

/** GET /orders */
router.get(
  '/orders',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const bind = { me: req.user.id, limit: limit + 1 };
    const where = ['user_id = @me'];
    if (cursor) {
      where.push('(created_at < @cursorCreatedAt OR (created_at = @cursorCreatedAt AND id < @cursorId))');
      bind.cursorCreatedAt = cursor.c;
      bind.cursorId = cursor.i;
    }
    const rows = db
      .prepare(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT @limit`)
      .all(bind);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    res.json({
      items: page.map((row) => orderJson(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /orders/:id - the buyer only. */
router.get(
  '/orders/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!row) throw ApiError.notFound('No such order', 'ORDER_NOT_FOUND');
    if (row.user_id !== req.user.id) {
      throw ApiError.forbidden('That order belongs to someone else', 'NOT_ORDER_OWNER');
    }
    res.json({ order: orderJson(row) });
  })
);

module.exports = router;
