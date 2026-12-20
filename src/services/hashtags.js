'use strict';

/**
 * Hashtags: extracted from post text at write time, used by explore and
 * trending. Tags are stored lowercase, one row per post and tag, with the
 * post's category and city so trending can be filtered by either.
 */

const db = require('../db');
const visibility = require('./visibility');

// Unicode-aware so Arabic hashtags work: #القاهرة is a tag like #cairo.
const TAG_RE = /#([\p{L}\p{N}_]{1,50})/gu;

function extractTags(text) {
  if (!text) return [];
  const out = new Set();
  TAG_RE.lastIndex = 0;
  let match;
  while ((match = TAG_RE.exec(String(text))) !== null) {
    out.add(match[1].toLowerCase());
  }
  return [...out];
}

const insertTag = db.prepare('INSERT OR IGNORE INTO hashtags (post_id, tag, category, city) VALUES (?, ?, ?, ?)');

function saveTags(postId, text, category = 'general', city = '') {
  for (const tag of extractTags(text)) {
    insertTag.run(postId, tag, category || 'general', city || '');
  }
}

function tagsOf(postId) {
  return db
    .prepare('SELECT tag FROM hashtags WHERE post_id = ? ORDER BY tag')
    .all(postId)
    .map((row) => row.tag);
}

/** Most used tags in a window, optionally narrowed by category and city. */
function trending({ hours = 24, category = null, city = null, limit = 10, viewerId = null } = {}) {
  const since = new Date(Date.now() - hours * 3600000).toISOString();
  // A tag that exists only inside a private group is not published, and a
  // friends-only post does not contribute a count to a public tag list.
  const where = ['p.created_at >= @since', visibility.postVisibleSql()];
  const bind = { since, limit, me: viewerId || null };

  if (category) {
    where.push('h.category = @category');
    bind.category = category;
  }
  if (city) {
    where.push('h.city = @city');
    bind.city = city;
  }

  return db
    .prepare(
      `SELECT h.tag, COUNT(DISTINCT h.post_id) AS uses
       FROM hashtags h JOIN posts p ON p.id = h.post_id
       JOIN users u ON u.id = p.user_id
       WHERE ${where.join(' AND ')}
       GROUP BY h.tag
       ORDER BY uses DESC, h.tag ASC
       LIMIT @limit`
    )
    .all(bind);
}

/** Tags on posts this user liked, most frequent first. Drives explore. */
function likedTagsOf(viewerId, limit = 5) {
  return db
    .prepare(
      `SELECT h.tag, COUNT(*) AS n
       FROM likes l JOIN hashtags h ON h.post_id = l.post_id
       WHERE l.user_id = ?
       GROUP BY h.tag
       ORDER BY n DESC, h.tag ASC
       LIMIT ?`
    )
    .all(viewerId, limit)
    .map((row) => row.tag);
}

module.exports = { extractTags, saveTags, tagsOf, trending, likedTagsOf };
