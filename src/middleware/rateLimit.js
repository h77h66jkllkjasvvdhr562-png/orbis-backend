'use strict';

/**
 * IP based rate limiting. Auth endpoints get a tight budget (brute force
 * protection); the rest of the API gets a looser one.
 */

const rateLimit = require('express-rate-limit');
const config = require('../config');

function handler(req, res) {
  res.status(429).json({
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests from this address. Please wait and try again.',
      requestId: req.id,
    },
  });
}

const common = {
  standardHeaders: true,
  legacyHeaders: false,
  handler,
  skip: (req) => req.method === 'OPTIONS',
};

// Only failed auth attempts count. A successful sign-in should not eat the
// budget of a legitimate user, while brute force still hits the wall fast.
const authLimiter = rateLimit({
  ...common,
  windowMs: config.rateLimit.authWindowMs,
  limit: config.rateLimit.authMax,
  skipSuccessfulRequests: true,
});

const apiLimiter = rateLimit({
  ...common,
  windowMs: config.rateLimit.apiWindowMs,
  limit: config.rateLimit.apiMax,
});

module.exports = { authLimiter, apiLimiter };
