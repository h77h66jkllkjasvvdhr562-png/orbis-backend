'use strict';

/**
 * The operator's side of the trends desk.
 *
 * Six routes, all behind the operator token (WORKER_ADMIN_TOKEN), because they
 * can publish to the feed, read the decision log and switch the source off:
 *
 *   GET  /trends/status      what the desk is doing, and what it is spending
 *   GET  /trends/log         every decision, with the reason it gave
 *   GET  /trends/refusals    the memory: what it refused and will not reconsider
 *   POST /trends/run         one cycle now, on demand, and the decisions it made
 *   POST /trends/kill        the switch: source off (or on) in a second
 *   POST /trends/reports     read one complaint: defect, joke, not ours, request
 *
 * The token is a header, not a query string, so it does not end up in logs.
 * Without WORKER_ADMIN_TOKEN the routes answer outside production and say why;
 * in production they refuse, because a switch anyone can reach is not a switch.
 */

const crypto = require('crypto');
const express = require('express');

const config = require('../config');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const worker = require('../worker');

const router = express.Router();

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function requireOperator(req, res, next) {
  const expected = worker.config.adminToken;
  const header = req.get('x-worker-token') || '';
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');

  if (!expected) {
    if (config.isProduction) {
      return next(
        ApiError.forbidden(
          'The trends operator token is not configured, so these routes are closed in production. Set WORKER_ADMIN_TOKEN.',
          'WORKER_TOKEN_NOT_CONFIGURED'
        )
      );
    }
    return next();
  }

  if ((header && safeEqual(header, expected)) || (bearer && safeEqual(bearer, expected))) return next();
  return next(ApiError.unauthorized('A valid operator token is required for the trends desk.', 'WORKER_TOKEN_REQUIRED'));
}

router.use('/trends', requireOperator);

/** GET /trends/status */
router.get(
  '/trends/status',
  asyncHandler(async (req, res) => {
    // The mining yield is printed here rather than claimed in a report: names
    // collected, channels attempted and accepted, and what they add an hour.
    let mining = null;
    try {
      const mine = require('../worker/mine');
      const report = mine.report();
      mining = {
        candidates: report.totals.reduce((acc, row) => ({ ...acc, [row.state]: row.n }), {}),
        top: report.top.slice(0, 5),
        note: 'Names out of ingested items. A name is only a subject once a channel passes the phrase test.',
      };
    } catch (error) {
      mining = { error: String(error && error.message).slice(0, 120) };
    }
    // Video platforms are a decision, not a gap. The status page says which are
    // accepted and which were refused, with the reason, so nobody reads one
    // platform as an oversight.
    let platforms = null;
    try {
      platforms = { video: require('../worker/kindsources').VIDEO_PLATFORMS };
    } catch (error) {
      platforms = { error: String(error && error.message).slice(0, 120) };
    }
    // The shelf, as the deadline report needs it: what is held, by kind and by
    // channel, and how long it lasts at the promised rate. A number that only
    // exists in a message is a number nobody can check.
    let shelf = null;
    try {
      const byKind = db
        .prepare(
          `SELECT p.category AS kind, COUNT(*) AS n
             FROM worker_clips w JOIN posts p ON p.id = w.post_id
            WHERE w.decision = 'published' AND w.hidden = 0 AND w.retired_at IS NULL
            GROUP BY 1 ORDER BY n DESC`
        )
        .all();
      const byChannel = db
        .prepare(
          `SELECT w.creator_name AS channel, COUNT(*) AS n
             FROM worker_clips w JOIN posts p ON p.id = w.post_id
            WHERE w.decision = 'published' AND w.hidden = 0 AND w.retired_at IS NULL
            GROUP BY 1 ORDER BY n DESC LIMIT 15`
        )
        .all();
      // A video is a video: the desk publishes channel uploads as posts with
      // media, not as reels, so counting p.kind = 'reel' reported 42 while the
      // shelf held nearly two hundred clips. Count what came from a video
      // platform instead.
      const reels = db
        .prepare(
          `SELECT COUNT(*) AS n FROM worker_clips w JOIN posts p ON p.id = w.post_id
            WHERE w.decision = 'published' AND w.hidden = 0 AND w.retired_at IS NULL
              AND (w.source IN ('youtube', 'youtube_live') OR p.kind = 'reel')`
        )
        .get().n;
      // A long film is not a reel and a live card is not a recording, so neither
      // counts toward the two-minute slot. Reporting one number for "videos"
      // made the shelf look half again as deep as the slot it feeds.
      const longForm = db
        .prepare(
          `SELECT COUNT(*) AS n FROM worker_clips w JOIN posts p ON p.id = w.post_id
            WHERE w.decision = 'published' AND w.hidden = 0 AND w.retired_at IS NULL
              AND p.category IN ('long_film', 'short_film')`
        )
        .get().n;
      const liveCards = db
        .prepare(
          `SELECT COUNT(*) AS n FROM worker_clips w
            WHERE w.decision = 'published' AND w.hidden = 0 AND w.retired_at IS NULL AND w.source = 'youtube_live'`
        )
        .get().n;
      const forReels = reels - longForm - liveCards;
      shelf = {
        total: byKind.reduce((sum, row) => sum + row.n, 0),
        videos: reels,
        videosForTheTwoMinuteSlot: Math.max(0, forReels),
        longForm,
        liveCards,
        hoursAtThirtyAnHour: Math.round((Math.max(0, forReels) / 30) * 10) / 10,
        byKind,
        byChannel,
        note: 'Hours is what the shelf lasts at one video every two minutes before a repeat. Supply is a different number and is reported separately.',
      };
    } catch (error) {
      shelf = { error: String(error && error.message).slice(0, 120) };
    }
    res.json({
      ...worker.status(),
      mining,
      platforms,
      shelf,
      note:
        'Quota units are counted per day against the source budget. Storage is what the desk is responsible for now, not the whole bucket.',
    });
  })
);

/** GET /trends/log?limit=&kind=&decision=&since= */
router.get(
  '/trends/log',
  asyncHandler(async (req, res) => {
    const limit = Number(req.query.limit || 100);
    if (!Number.isFinite(limit) || limit <= 0 || limit > 500) {
      throw ApiError.badRequest('Invalid limit', [{ path: 'limit', message: 'must be between 1 and 500' }]);
    }
    const kind = req.query.kind ? String(req.query.kind) : null;
    if (kind && !['clip', 'report', 'run'].includes(kind)) {
      throw ApiError.badRequest('Invalid kind', [{ path: 'kind', message: 'one of clip, report, run' }]);
    }
    const items = worker.log.list({
      limit,
      kind,
      decision: req.query.decision ? String(req.query.decision) : null,
      since: req.query.since ? String(req.query.since) : null,
    });
    res.json({
      count: items.length,
      items,
      note: 'Newest first. Every row is a decision the desk made, with the reason it gave at the time.',
    });
  })
);

/** GET /trends/refusals?limit= */
router.get(
  '/trends/refusals',
  asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), 500);
    const rows = db
      .prepare('SELECT * FROM worker_refusals ORDER BY refused_at DESC LIMIT ?')
      .all(limit);
    res.json({
      count: rows.length,
      items: rows.map((row) => ({
        source: row.source,
        sourceId: row.source_id,
        title: row.title,
        reasonCode: row.reason_code,
        reasonText: row.reason_text,
        refusedAt: row.refused_at,
        timesSeen: row.times_seen,
      })),
      note: 'A refusal is remembered by source and id. The same clip does not come back to be judged again.',
    });
  })
);

/** GET /trends/mix — is the scroll a mix, or football with some news in it? */
router.get(
  '/trends/mix',
  asyncHandler(async (req, res) => {
    const mixer = require('../worker/mixer');
    const report = mixer.report({ sample: Number(req.query.sample) || 100 });
    const ordered = mixer.order(mixer.pool({ limit: Number(req.query.limit) || 40 }));
    res.json({
      mix: report,
      supply: mixer.supply(),
      next: ordered.slice(0, 20).map((item) => ({ postId: item.id, kind: item.kind, subject: item.subjectId, score: item.score, forced: item.forced })),
      note:
        'The mixer orders by relevance minus sameness: an item pays a penalty when it repeats the subject or the kind before it, and a hard cap stops any subject or kind running too long. `forced` marks the places where nothing else could go there, which is the number that says the pool is too narrow, not the order.',
    });
  })
);

/** POST /trends/run { job?, cycle?, trigger? } */
router.post(
  '/trends/run',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const job = ['news', 'clubs', 'kinds'].includes(body.job) ? body.job : 'video';
    if (body.job !== undefined && !['news', 'video', 'clubs', 'kinds'].includes(body.job)) {
      throw ApiError.badRequest('Invalid job', [{ path: 'job', message: 'one of news, video, clubs, kinds' }]);
    }
    const cycle = body.cycle === undefined ? null : Number(body.cycle);
    if (cycle !== null && (!Number.isInteger(cycle) || cycle < 1)) {
      throw ApiError.badRequest('Invalid cycle', [{ path: 'cycle', message: 'must be a positive integer' }]);
    }
    const summary =
      job === 'news'
        ? await worker.runNewsOnce({ trigger: 'manual' })
        : job === 'kinds'
          ? await worker.runKindsOnce({ trigger: 'manual' })
          : job === 'clubs'
            ? await worker.runClubsOnce({ trigger: 'manual' })
          : await worker.runOnce({ trigger: 'manual', cycle });
    res.json({ job, run: summary, note: 'One cycle, run on demand. The scheduler is unaffected.' });
  })
);

/** POST /trends/kill { enabled } */
router.post(
  '/trends/kill',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (typeof body.enabled !== 'boolean') {
      throw ApiError.badRequest('enabled is required', [{ path: 'enabled', message: 'true to switch the source on, false to switch it off' }]);
    }
    const result = await worker.setSourceEnabled(body.enabled);
    res.json({
      ...result,
      note: body.enabled
        ? 'The source is on: the loop restarted and its clips are visible again.'
        : 'The source is off: the loop is stopped and every clip it published has left the feeds. The rest of the app is untouched.',
    });
  })
);

/** POST /trends/reports { text, reporterId? } */
router.post(
  '/trends/reports',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 2000) {
      throw ApiError.badRequest('text is required', [{ path: 'text', message: '1 to 2000 characters' }]);
    }
    const verdict = worker.reports.classify(text);
    const entry = worker.log.record({
      kind: 'report',
      subjectId: body.reporterId ? String(body.reporterId).slice(0, 80) : 'anonymous',
      subjectTitle: text.slice(0, 140),
      decision: verdict.verdict,
      reasonCode: verdict.verdict,
      reasonText: verdict.reason,
      engine: 'rules',
      evidence: { ...verdict.signals, severity: verdict.severity, confidence: verdict.confidence, component: verdict.component },
    });
    res.json({
      decisionId: entry.id,
      verdict: verdict.verdict,
      severity: verdict.severity,
      component: verdict.component,
      confidence: verdict.confidence,
      reason: verdict.reason,
      signals: verdict.signals,
      note: 'The decision is logged with the clips. Nothing is filed or fixed from here.',
    });
  })
);

module.exports = router;
