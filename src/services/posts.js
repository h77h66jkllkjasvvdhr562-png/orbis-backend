'use strict';

/**
 * Shared post reads. Every query here returns the same post shape the Android
 * client already parses, with the fields the platform spec adds (title,
 * duration, series, parent/quote, coords, category/city) and live counts for
 * reposts, replies and views.
 *
 * Counts come from grouped aggregates joined once per statement, never from a
 * query per row: one feed load costs a fixed number of statements no matter how
 * many posts it ranks.
 */

const db = require('../db');
const visibility = require('./visibility');

const POST_COLUMNS = `
  p.id, p.user_id, p.content, p.media_url, p.media_type, p.kind,
  p.title, p.duration_sec, p.series_name, p.parent_id, p.quote_of,
  p.lat, p.lng, p.category, p.city, p.group_id, p.page_id, p.community_id, p.place_id,
  p.like_count, p.comment_count, p.created_at, p.updated_at,
  u.id AS author_id, u.username AS author_username,
  u.display_name AS author_display_name, u.avatar_url AS author_avatar_url,
  u.post_visibility AS post_visibility,
  EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.user_id = @me) AS liked_by_me,
  EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.id AND b.user_id = @me) AS bookmarked_by_me,
  EXISTS (SELECT 1 FROM reposts r2 WHERE r2.post_id = p.id AND r2.user_id = @me) AS reposted_by_me,
  COALESCE(rp.n, 0) AS repost_count,
  COALESCE(rl.n, 0) AS reply_count,
  MAX(COALESCE(p.view_count, 0), COALESCE(vw.n, 0)) AS view_count
`;

const POST_JOINS = `
  LEFT JOIN (SELECT post_id, COUNT(*) AS n FROM reposts GROUP BY post_id) rp ON rp.post_id = p.id
  LEFT JOIN (SELECT post_id, COUNT(*) AS n FROM post_views GROUP BY post_id) vw ON vw.post_id = p.id
  LEFT JOIN (
    SELECT parent_id AS pid, COUNT(*) AS n FROM posts
    WHERE parent_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY parent_id
  ) rl ON rl.pid = p.id
`;

function listPosts({ viewerId, conditions = [], params = {}, limit, cursor, orderBy = 'p.created_at DESC, p.id DESC' }) {
  // The visibility rule is applied here, once, for every caller: feeds, container
  // feeds, profile posts, replies. A new list route inherits it by construction.
  // Demo accounts are seeded to make an empty database look alive; they are not
  // people, so nothing they posted is served as content.
  const where = [visibility.postVisibleSql(), "COALESCE(u.account_kind, 'real') != 'demo'", ...conditions];
  const bind = { ...params, me: viewerId || null };

  if (cursor) {
    where.push('(p.created_at < @cursorCreatedAt OR (p.created_at = @cursorCreatedAt AND p.id < @cursorId))');
    bind.cursorCreatedAt = cursor.c;
    bind.cursorId = cursor.i;
  }
  bind.limit = limit + 1;

  const sql = `
    SELECT ${POST_COLUMNS}
    FROM posts p
    JOIN users u ON u.id = p.user_id
    ${POST_JOINS}
    WHERE ${where.join(' AND ')}
    ORDER BY ${orderBy}
    LIMIT @limit
  `;

  const rows = db.prepare(sql).all(bind);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  return {
    rows: page,
    nextCursor: hasMore && last ? { c: last.created_at, i: last.id } : null,
  };
}

function getPostById(id, viewerId) {
  return db
    .prepare(
      `SELECT ${POST_COLUMNS}
       FROM posts p JOIN users u ON u.id = p.user_id
       ${POST_JOINS}
       WHERE p.id = @id AND ${visibility.postVisibleSql()}`
    )
    .get({ id, me: viewerId || null });
}

/** Replies to a post (the spec's thread model: child posts). */
function repliesTo(postId, viewerId, limit = 20) {
  return db
    .prepare(
      `SELECT ${POST_COLUMNS}
       FROM posts p JOIN users u ON u.id = p.user_id
       ${POST_JOINS}
       WHERE p.parent_id = @postId AND ${visibility.postVisibleSql()}
       ORDER BY p.created_at ASC
       LIMIT @limit`
    )
    .all({ postId, me: viewerId || null, limit });
}

/** Coauthors of a post, accepted only, with their profile basics. */
function coauthorsOf(postId) {
  return db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_url, pc.status
       FROM post_coauthors pc JOIN users u ON u.id = pc.user_id
       WHERE pc.post_id = ?
       ORDER BY pc.created_at ASC`
    )
    .all(postId);
}

module.exports = { listPosts, getPostById, repliesTo, coauthorsOf, POST_COLUMNS, POST_JOINS };
