'use strict';

/**
 * Cursor pagination helpers. A cursor is base64url(JSON) of the last row's
 * sort key, so paging is stable even when new rows are inserted on top.
 */

const config = require('../config');
const { ApiError } = require('./errors');

function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.c) {
      throw new Error('bad cursor');
    }
    return parsed;
  } catch (err) {
    throw ApiError.badRequest('Invalid pagination cursor', [{ path: 'cursor', message: 'is not a valid cursor' }]);
  }
}

function parseLimit(raw) {
  const { defaultLimit, maxLimit } = config.pagination;
  if (raw === undefined || raw === '') return defaultLimit;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw ApiError.badRequest('Invalid limit', [{ path: 'limit', message: 'must be a positive integer' }]);
  }
  return Math.min(n, maxLimit);
}

/**
 * Offset cursor, for ranked lists (search) where a sort-key cursor would be
 * meaningless. The client treats it as opaque either way.
 */
function decodeOffsetCursor(cursor) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !Number.isInteger(parsed.o) || parsed.o < 0) {
      throw new Error('bad offset cursor');
    }
    return parsed;
  } catch (err) {
    throw ApiError.badRequest('Invalid pagination cursor', [
      { path: 'cursor', message: 'is not a valid cursor' },
    ]);
  }
}

module.exports = { encodeCursor, decodeCursor, decodeOffsetCursor, parseLimit };
