'use strict';

/**
 * What people actually did with the clips, and what the desk learns from it.
 *
 * Two tables, one loop. `worker_clip_stats` gets one row per live clip per day,
 * read from the post the desk published: views, likes, comments. `worker_priors`
 * is the summary the judgement reads back: for each region, category, source and
 * creator, how many clips we have seen and how they did.
 *
 * The loop is deliberately weak at first: with fewer than five clips in a bucket
 * there is no prior and the score does not move. A judgement that changes on one
 * good day is a judgement that chases noise.
 *
 * The fields exist before real traffic does, on purpose. The first week of real
 * clips is the only chance to learn what works in this feed, and a week of data
 * that was never recorded cannot be reconstructed.
 */

const db = require('../db');
const workerConfig = require('./config');
const state = require('./state');

const ENGAGEMENT = 'likes + 2 * comments';

function upsertStats(row) {
  db.prepare(
    `INSERT INTO worker_clip_stats (clip_id, day, views, likes, comments, captured_at)
     VALUES (@clip_id, @day, @views, @likes, @comments, @captured_at)
     ON CONFLICT(clip_id, day) DO UPDATE SET
       views = @views, likes = @likes, comments = @comments, captured_at = @captured_at`
  ).run(row);
}

/**
 * One snapshot per day. Safe to call every cycle: it does nothing twice on the
 * same day, and a clip that retired keeps the rows it already has.
 */
function snapshot({ now = Date.now(), force = false } = {}) {
  if (!workerConfig.feedback.enabled) return { skipped: 'disabled' };
  const day = new Date(now).toISOString().slice(0, 10);
  if (!force && state.get('stats_day', null) === day) return { skipped: 'already_captured', day };

  const rows = db
    .prepare(
      `SELECT c.id AS clip_id, c.region, c.source, p.view_count AS views, p.like_count AS likes, p.comment_count AS comments
       FROM worker_clips c JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL AND p.deleted_at IS NULL`
    )
    .all();

  const at = new Date(now).toISOString();
  let captured = 0;
  for (const row of rows) {
    upsertStats({
      clip_id: row.clip_id,
      day,
      views: Number(row.views) || 0,
      likes: Number(row.likes) || 0,
      comments: Number(row.comments) || 0,
      captured_at: at,
    });
    captured += 1;
  }

  recomputePriors();
  state.set('stats_day', day);
  return { day, captured };
}

/** Rebuild the priors from every snapshot on record. */
function recomputePriors() {
  const rows = db
    .prepare(
      `SELECT c.region, c.source, c.creator_name, p.category,
              s.views, s.likes, s.comments
       FROM worker_clip_stats s
       JOIN worker_clips c ON c.id = s.clip_id
       JOIN posts p ON p.id = c.post_id`
    )
    .all();

  const buckets = new Map();
  const add = (key, kind, views, engagement) => {
    if (!buckets.has(key)) buckets.set(key, { kind, n: 0, engagement: 0, views: 0 });
    const bucket = buckets.get(key);
    bucket.n += 1;
    bucket.engagement += engagement;
    bucket.views += views;
  };

  for (const row of rows) {
    const views = Number(row.views) || 0;
    const engagement = (Number(row.likes) || 0) + 2 * (Number(row.comments) || 0);
    if (row.region) add(`region:${row.region}`, 'region', views, engagement);
    if (row.category) add(`category:${row.category}`, 'category', views, engagement);
    if (row.source) add(`source:${row.source}`, 'source', views, engagement);
    if (row.creator_name) add(`creator:${row.creator_name}`, 'creator', views, engagement);
  }

  const at = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO worker_priors (key, kind, n, mean_rate, updated_at)
     VALUES (@key, @kind, @n, @mean_rate, @updated_at)
     ON CONFLICT(key) DO UPDATE SET n = @n, mean_rate = @mean_rate, updated_at = @updated_at`
  );
  let written = 0;
  for (const [key, bucket] of buckets) {
    const meanRate = bucket.views > 0 ? bucket.engagement / bucket.views : 0;
    upsert.run({ key, kind: bucket.kind, n: bucket.n, mean_rate: meanRate, updated_at: at });
    written += 1;
  }
  return { buckets: written, samples: rows.length };
}

function allPriors() {
  const map = new Map();
  for (const row of db.prepare('SELECT * FROM worker_priors').all()) {
    map.set(row.key, row);
  }
  return map;
}

/**
 * How much the record moves a clip's score. Bounded by maxBonus, zero until the
 * bucket has enough samples, and always reported in the evidence so a reader can
 * see the adjustment rather than wonder about it.
 *
 * @returns {{bonus:number, key:string|null, n:number, rate:number, why:string}}
 */
function priorFor({ region, category, source }, priors) {
  const cfg = workerConfig.feedback;
  if (!cfg.enabled) return { bonus: 0, key: null, n: 0, rate: 0, why: 'feedback_disabled' };
  const map = priors || allPriors();

  let best = null;
  for (const key of [`creator:${source}`, `category:${category}`, `region:${region}`]) {
    if (!key) continue;
    const row = map.get(key);
    if (row && row.n >= cfg.minSamples && (!best || row.n > best.n)) best = row;
  }
  if (!best) return { bonus: 0, key: null, n: 0, rate: 0, why: `no_bucket_with_${cfg.minSamples}_samples` };

  // 2% engagement per view is healthy for a small feed, 0.5% is weak. The bonus
  // is linear between them and clamped, so one bucket cannot decide a clip.
  const rate = best.mean_rate;
  const scaled = (rate - 0.01) / 0.01;
  const bonus = Math.max(-cfg.maxBonus, Math.min(cfg.maxBonus, Math.round(scaled * cfg.maxBonus)));
  return {
    bonus,
    key: best.key,
    n: best.n,
    rate: Math.round(rate * 10000) / 10000,
    why: `${best.key} with ${best.n} samples at ${(rate * 100).toFixed(2)}% engagement`,
  };
}

function summary() {
  const rows = db.prepare('SELECT * FROM worker_priors ORDER BY n DESC LIMIT 20').all();
  const days = db.prepare('SELECT COUNT(DISTINCT day) AS days, COUNT(*) AS rows FROM worker_clip_stats').get();
  return {
    snapshots: { days: days.days, rows: days.rows },
    buckets: rows.map((row) => ({ key: row.key, kind: row.kind, n: row.n, meanRate: row.mean_rate, updatedAt: row.updated_at })),
    engagement: ENGAGEMENT,
    note: 'A bucket needs samples before it moves a score. Until then the desk judges on the clip alone.',
  };
}

module.exports = { snapshot, recomputePriors, allPriors, priorFor, summary, ENGAGEMENT };
