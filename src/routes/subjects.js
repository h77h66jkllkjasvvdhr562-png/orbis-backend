'use strict';

/**
 * Subject pages, one route for every type.
 *
 *   GET  /subjects            every subject, filtered by ?kind=
 *   GET  /subjects/:slug      one page: items, labels, counts, where it filled from
 *   POST /subjects            register a subject (operator token): name, kind, query
 *
 * The route does not know what a club is. A club, a news section, art, comedy, a
 * celebrity and a social wave are all subjects, and the page they get is built by
 * the same code with the same order and the same labels.
 */

const express = require('express');

const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const worker = require('../worker');
const subjects = require('../worker/subjects');
const subjectpage = require('../worker/subjectpage');

const router = express.Router();

function requireOperator(req, res, next) {
  const expected = worker.config.adminToken;
  if (!expected) {
    if (process.env.NODE_ENV === 'production') {
      return next(ApiError.forbidden('The operator token is not configured, so registering a subject is closed.', 'WORKER_TOKEN_NOT_CONFIGURED'));
    }
    return next();
  }
  const header = req.get('x-worker-token') || '';
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (header === expected || bearer === expected) return next();
  return next(ApiError.unauthorized('A valid operator token is required.', 'WORKER_TOKEN_REQUIRED'));
}

/** GET /subjects?kind= */
router.get(
  '/subjects',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const kind = req.query.kind || null;
    if (kind && !subjects.TYPES[kind]) {
      throw ApiError.badRequest('Unknown subject type', [{ path: 'kind', message: `one of ${Object.keys(subjects.TYPES).join(', ')}` }]);
    }
    const rows = subjects.list({ kind, limit: Number(req.query.limit) || 50 });
    res.json({
      items: rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        kind: row.kind,
        name: row.name,
        nameLatin: row.name_latin,
        itemCount: row.item_count,
        lastItemAt: row.last_item_at,
        bar: subjects.barFor(row.kind),
      })),
      types: Object.fromEntries(Object.entries(subjects.TYPES).map(([key, value]) => [key, subjects.barFor(key)])),
      nextCursor: null,
    });
  })
);

/** GET /subjects/:slug */
router.get(
  '/subjects/:slug',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const subject = subjects.get(req.params.slug);
    if (!subject) throw ApiError.notFound('No such subject', 'SUBJECT_NOT_FOUND');
    const result = await subjectpage.page(subject, {
      limit: Number(req.query.limit) || subjectpage.PAGE.target,
      cap: req.query.fill === '0' ? 0 : null,
    });
    res.json(result);
  })
);

/** POST /subjects — the operator registers one: { kind, name, newsQuery?, aliases? } */
router.post(
  '/subjects',
  requireOperator,
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (!body.name || !String(body.name).trim()) {
      throw ApiError.badRequest('A subject needs a name', [{ path: 'name', message: 'required' }]);
    }
    if (!subjects.TYPES[body.kind]) {
      throw ApiError.badRequest('Unknown subject type', [{ path: 'kind', message: `one of ${Object.keys(subjects.TYPES).join(', ')}` }]);
    }
    const row = subjects.register({
      kind: body.kind,
      name: String(body.name).trim(),
      slug: body.slug,
      nameLatin: body.nameLatin,
      aliases: Array.isArray(body.aliases) ? body.aliases : [],
      newsQuery: body.newsQuery,
    });
    res.status(201).json({ subject: { id: row.id, slug: row.slug, kind: row.kind, name: row.name, bar: subjects.barFor(row.kind) } });
  })
);

/** POST /subjects/:slug/follow — the strongest signal a reader can give. */
router.post(
  '/subjects/:slug/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const subject = subjects.get(req.params.slug);
    if (!subject) throw ApiError.notFound('No such subject', 'SUBJECT_NOT_FOUND');
    const profile = require('../worker/profile');
    profile.follow(req.user.id, { subjectId: subject.id, subjectKind: subject.kind });
    res.json({ following: true, subject: { id: subject.id, slug: subject.slug, kind: subject.kind }, halfLifeDays: profile.HALF_LIVES.follow });
  })
);

/** DELETE /subjects/:slug/follow */
router.delete(
  '/subjects/:slug/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const subject = subjects.get(req.params.slug);
    if (!subject) throw ApiError.notFound('No such subject', 'SUBJECT_NOT_FOUND');
    const profile = require('../worker/profile');
    profile.unfollow(req.user.id, { subjectId: subject.id });
    res.json({ following: false, subject: { id: subject.id, slug: subject.slug } });
  })
);

/**
 * POST /profile/signals { signal, subjectId?, subjectKind?, postId?, progress? }
 * The app's like, comment, share, open and watch-through all land here.
 */
router.post(
  '/profile/signals',
  requireAuth,
  asyncHandler(async (req, res) => {
    const profile = require('../worker/profile');
    const body = req.body || {};
    if (!profile.SIGNAL_WEIGHTS[body.signal]) {
      throw ApiError.badRequest('Unknown signal', [{ path: 'signal', message: `one of ${Object.keys(profile.SIGNAL_WEIGHTS).join(', ')}` }]);
    }
    const id = profile.record(req.user.id, {
      signal: body.signal,
      subjectId: body.subjectId || null,
      subjectKind: body.subjectKind || null,
      postId: body.postId || null,
      progress: body.progress === undefined ? null : body.progress,
    });
    const affinities = profile.affinities(req.user.id);
    res.status(201).json({
      id,
      profile: {
        signals: affinities.signals,
        subjects: Object.fromEntries([...affinities.subjects.entries()].map(([key, value]) => [key, Math.round(value * 100) / 100])),
        kinds: Object.fromEntries([...affinities.kinds.entries()].map(([key, value]) => [key, Math.round(value * 100) / 100])),
      },
      halfLives: profile.HALF_LIVES,
    });
  })
);

/** GET /profile — what the desk thinks this reader is into, with the numbers. */
router.get(
  '/profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    const profile = require('../worker/profile');
    const affinities = profile.affinities(req.user.id);
    res.json({
      signals: affinities.signals,
      hasSignals: affinities.hasSignals,
      subjects: [...affinities.subjects.entries()].map(([subject, weight]) => ({ subject, weight: Math.round(weight * 100) / 100 })).sort((a, b) => b.weight - a.weight),
      kinds: [...affinities.kinds.entries()].map(([kind, weight]) => ({ kind, weight: Math.round(weight * 100) / 100 })).sort((a, b) => b.weight - a.weight),
      follows: profile.follows(req.user.id),
      halfLives: profile.HALF_LIVES,
      weights: profile.SIGNAL_WEIGHTS,
    });
  })
);

module.exports = router;
