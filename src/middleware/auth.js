'use strict';

const db = require('../db');
const { ApiError } = require('../utils/errors');
const { verifyAccessToken } = require('../services/tokens');

const selectUser = db.prepare('SELECT * FROM users WHERE id = ?');

function extractToken(req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function loadUser(token) {
  const payload = verifyAccessToken(token);
  const user = selectUser.get(payload.sub);
  if (!user) {
    throw ApiError.unauthorized('Account no longer exists', 'ACCOUNT_NOT_FOUND');
  }
  return user;
}

/** Reject the request unless a valid Bearer access token is present. */
function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return next(ApiError.unauthorized('Missing Bearer access token', 'MISSING_TOKEN'));
  }
  try {
    req.user = loadUser(token);
    req.auth = { token };
    return next();
  } catch (err) {
    return next(err);
  }
}

/** Attach req.user when a valid token is present, otherwise continue anonymously. */
function optionalAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) return next();
  try {
    req.user = loadUser(token);
  } catch (err) {
    // An invalid token on an optional route is treated as anonymous.
    req.user = undefined;
  }
  return next();
}

module.exports = { requireAuth, optionalAuth, extractToken };
