'use strict';

/**
 * GET /search?q= - search post text, comment text and author names.
 *
 * Results are ranked (SQLite FTS5 bm25, or a LIKE scan ranked in JS when FTS5
 * is unavailable), paginated by an opaque offset cursor, and carry the matched
 * field, a snippet with the matched words wrapped in ⟦ ⟧, and the matched
 * words themselves so the client can highlight without re-implementing Arabic
 * normalisation.
 */

const express = require('express');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeOffsetCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const postService = require('../services/posts');
const search = require('../services/search');
const blocks = require('../services/blocks');
const settings = require('../services/settings');

const router = express.Router();

const selectComment = db.prepare(`
  SELECT c.id, c.post_id, c.content, c.created_at,
         u.id AS author_id, u.username AS author_username,
         u.display_name AS author_display_name, u.avatar_url AS author_avatar_url
  FROM comments c JOIN users u ON u.id = c.user_id
  WHERE c.id = ? AND c.deleted_at IS NULL
`);

router.get(
  '/search',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!rawQuery) {
      throw ApiError.validation('Search needs a query', [{ path: 'q', message: 'is required' }]);
    }
    if (rawQuery.length > 100) {
      throw ApiError.validation('Search query is too long', [{ path: 'q', message: 'max 100 characters' }]);
    }

    const limit = parseLimit(req.query.limit);

    // "#tag" searches hashtags instead of text, like the spec's search route.
    if (rawQuery.startsWith('#')) {
      const tag = rawQuery.slice(1).trim().toLowerCase();
      if (!tag) {
        throw ApiError.validation('Search needs a tag after #', [{ path: 'q', message: 'e.g. q=%23cairo' }]);
      }
      const rows = postService.listPosts({
        viewerId: req.user.id,
        conditions: [
          'EXISTS (SELECT 1 FROM hashtags h WHERE h.post_id = p.id AND h.tag = @tag)',
          blocks.postVisibilityFilter(req.user.id).sql,
          settings.postVisibilityCondition(),
        ],
        params: { tag, meId: req.user.id },
        limit,
        cursor: decodeCursor(req.query.cursor),
      });
      return res.json({
        query: { raw: rawQuery, mode: 'hashtag', tag },
        engine: 'hashtag',
        total: rows.rows.length,
        items: rows.rows.map((row) => ({
          kind: 'post',
          post: serialize.post(row),
          comment: null,
          matchedField: 'hashtag',
          matchedFields: ['hashtag'],
          snippet: row.content ? row.content.slice(0, 220) : '',
          highlights: [`#${tag}`],
          authorName: row.author_display_name,
          createdAt: row.created_at,
          score: null,
        })),
        nextCursor: rows.nextCursor ? encodeCursor(rows.nextCursor) : null,
        ranking: {
          order: 'newest_first',
          scoring: 'hashtag exact match, newest first',
          snippetMarkers: { open: search.MARK_OPEN, close: search.MARK_CLOSE },
        },
      });
    }

    const cursor = decodeOffsetCursor(req.query.cursor);
    const offset = cursor ? cursor.o : 0;

    const result = search.search({ q: rawQuery, limit, offset, viewerId: req.user.id });

    const items = [];
    for (const hit of result.rows) {
      const postRow = postService.getPostById(hit.postId, req.user.id);
      if (!postRow) continue; // deleted post: never surface its text

      let comment = null;
      if (hit.kind === 'comment' && hit.commentId) {
        const commentRow = selectComment.get(hit.commentId);
        if (!commentRow) continue; // deleted comment
        comment = serialize.comment(commentRow);
      }

      items.push({
        kind: hit.kind, // "post" when the text matched, "comment" when a comment matched
        post: serialize.post(postRow),
        comment,
        matchedField: hit.matchedField,
        matchedFields: hit.matchedFields,
        snippet: hit.snippet,
        highlights: hit.highlights,
        authorName: hit.authorName,
        createdAt: hit.createdAt,
        score: hit.score,
      });
    }

    const nextOffset = offset + result.rows.length;

    res.json({
      query: result.query,
      engine: result.engine,
      total: result.total,
      items,
      nextCursor: nextOffset < result.total ? encodeCursor({ o: nextOffset }) : null,
      ranking: {
        order: result.engine === 'fts5' ? 'bm25_desc' : 'match_score_desc',
        scoring:
          result.engine === 'fts5'
            ? 'SQLite FTS5 bm25, body weight 1.0, author name weight 2.0; more matched query terms and rarer terms rank higher'
            : 'FTS5 unavailable: LIKE prefilter, then JS score (1 per body token, 2 per author token, +3 when every token matches), newest first on ties',
        normalization: 'Arabic: أ إ آ ٱ -> ا, ى -> ي, ة -> ه, ؤ -> و, ئ -> ي, harakat and tatweel removed, digits unified, lowercased',
        snippetMarkers: { open: search.MARK_OPEN, close: search.MARK_CLOSE },
      },
    });
  })
);

module.exports = router;
