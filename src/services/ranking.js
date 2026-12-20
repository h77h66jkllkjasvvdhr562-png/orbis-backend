'use strict';

/**
 * The ranked "for you" feed.
 *
 * Scoring, exactly as implemented here:
 *
 *   engagement = likes + 2*reposts + 1.5*replies + 0.05*views
 *   freshness  = exp(-ageHours / 48)
 *   relation   = 2.0 close friend | 1.5 followed | 0.5 own post | 1.0 otherwise
 *   score      = (1 + engagement) * freshness * relation
 *
 * The candidate window is the newest 300 top-level posts, then the page is
 * taken from the ranked list. Counts arrive as grouped aggregates joined to the
 * candidate query, so a feed load is a fixed handful of statements: nothing in
 * this file issues a query per post.
 *
 * Unlike the Flask prototype, the candidate filter has no kind restriction:
 * reels and videos are ranked alongside posts and articles.
 */

const db = require('../db');
const posts = require('./posts');
const settings = require('./settings');
const blocks = require('./blocks');
const visibility = require('./visibility');

const CANDIDATE_WINDOW = 300;
const HALF_LIFE_HOURS = 48;

function candidates(viewerId) {
  const sql = `
    SELECT ${posts.POST_COLUMNS},
           COALESCE(lk.n, 0) AS engagement_likes
    FROM posts p
    JOIN users u ON u.id = p.user_id
    ${posts.POST_JOINS}
    LEFT JOIN (SELECT post_id, COUNT(*) AS n FROM likes GROUP BY post_id) lk ON lk.post_id = p.id
    WHERE ${visibility.postVisibleSql()}
      AND p.parent_id IS NULL
      AND p.kind IN ('post', 'reel', 'video', 'article')
      AND ${blocks.postVisibilityFilter(viewerId).sql}
      AND ${settings.postVisibilityCondition()}
    ORDER BY p.created_at DESC
    LIMIT ${CANDIDATE_WINDOW}
  `;
  return db.prepare(sql).all({ me: viewerId, meId: viewerId });
}

function relationshipsOf(viewerId) {
  const followed = new Set(
    db
      .prepare('SELECT following_id FROM follows WHERE follower_id = ?')
      .all(viewerId)
      .map((row) => row.following_id)
  );
  const close = new Set(
    db
      .prepare('SELECT friend_id FROM close_friends WHERE owner_id = ?')
      .all(viewerId)
      .map((row) => row.friend_id)
  );
  return { followed, close };
}

function scoreOf(row, viewerId, { followed, close }) {
  const engagement =
    Number(row.engagement_likes || 0) +
    2 * Number(row.repost_count || 0) +
    1.5 * Number(row.reply_count || 0) +
    0.05 * Number(row.view_count || 0);

  const ageHours = Math.max(0, (Date.now() - new Date(row.created_at).getTime()) / 3600000);
  const freshness = Math.exp(-ageHours / HALF_LIFE_HOURS);

  let relation = 1.0;
  if (close.has(row.user_id)) relation = 2.0;
  else if (followed.has(row.user_id)) relation = 1.5;
  if (row.user_id === viewerId) relation = 0.5;

  return {
    score: (1 + engagement) * freshness * relation,
    engagement,
    freshness,
    relation,
  };
}

/**
 * Reason codes for a ranked item. The code names the strongest relationship or
 * engagement driver, and the detail spells out the arithmetic so the label can
 * never be prettier than the truth.
 */
function reasonFor(row, viewerId, parts) {
  const round = (n) => Math.round(n * 1000) / 1000;
  const detail = `score ${round(parts.score)} = (1 + ${round(parts.engagement)} engagement) × ${round(
    parts.freshness
  )} freshness × ${parts.relation} relation`;

  if (row.user_id === viewerId) {
    return { code: 'own_post', label: 'Your post', detail };
  }
  if (parts.relation === 2.0) {
    return { code: 'close_friend_post', label: `From ${row.author_display_name}, a close friend`, detail };
  }
  if (parts.relation === 1.5) {
    return { code: 'followed_author', label: `From ${row.author_display_name}, who you follow`, detail };
  }
  if (parts.engagement >= 1) {
    return { code: 'popular', label: `Popular post from ${row.author_display_name}`, detail };
  }
  return { code: 'recent', label: `Recent from ${row.author_display_name}`, detail };
}

function rankingInfo() {
  return {
    order: 'score_desc',
    scoring:
      'score = (1 + engagement) * freshness * relation, where engagement = likes + 2*reposts + 1.5*replies + 0.05*views, freshness = exp(-ageHours/48), relation = 2.0 close friend, 1.5 followed, 0.5 own, 1.0 otherwise',
    candidateWindow: `newest ${CANDIDATE_WINDOW} top-level posts`,
    kinds: ['post', 'reel', 'video', 'article'],
    counts:
      'likes, reposts, replies and views are computed with grouped aggregates joined once to the candidate set, not with a query per post',
    reasonCodes: ['own_post', 'close_friend_post', 'followed_author', 'popular', 'recent'],
  };
}

/**
 * @returns {{rows: object[], scored: object[], meta: object}}
 */
function forYouFeed({ viewerId, limit, offset = 0 }) {
  const rows = candidates(viewerId);
  const rel = relationshipsOf(viewerId);

  const scored = rows.map((row) => {
    const parts = scoreOf(row, viewerId, rel);
    return { row, parts, reason: reasonFor(row, viewerId, parts) };
  });

  scored.sort((a, b) => b.parts.score - a.parts.score || String(b.row.created_at).localeCompare(String(a.row.created_at)));

  return {
    scored: scored.slice(offset, offset + limit),
    total: scored.length,
  };
}

module.exports = { forYouFeed, rankingInfo, scoreOf, CANDIDATE_WINDOW };
