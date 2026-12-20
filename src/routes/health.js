'use strict';

const express = require('express');
const pkg = require('../../package.json');
const config = require('../config');
const db = require('../db');

const router = express.Router();

const startedAt = Date.now();

/** GET /health - liveness + readiness in one call. */
router.get('/health', (req, res) => {
  let database = 'ok';
  try {
    if (!db.ping()) database = 'error';
  } catch (err) {
    database = 'error';
  }

  const healthy = database === 'ok';
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: pkg.name,
    version: pkg.version,
    env: config.env,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    time: new Date().toISOString(),
    database,
    ai: { configured: config.ai.enabled, model: config.ai.enabled ? config.ai.model : null },
  });
});

/** GET / - small index so a bare deploy URL is not a 404. */
router.get('/', (req, res) => {
  res.json({
    service: pkg.name,
    version: pkg.version,
    docs: 'See API.md in the repository for every endpoint.',
    health: '/health',
  });
});

module.exports = router;
