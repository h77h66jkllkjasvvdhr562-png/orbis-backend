'use strict';

/**
 * Feeds beyond the app's existing /feed: the spec's /feed/following alias, the
 * ranked /feed/for-you, /explore by interest tags, and /trending.
 *
 * Routes 19 to 22 in CONTRACT.md.
 */

const express = require('express');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeOffsetCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const postService = require('../services/posts');
const ranking = require('../services/ranking');
const hashtags = require('../services/hashtags');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const { feedContext, explainReason, rankingInfo } = require('../services/reasons');

const router = express.Router();

/**
 * GET /feed/following
 * Alias of /feed?scope=following with the same envelope, so the spec's path and
 * the app's existing parser both work.
 */
router.get(
  '/feed/following',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const scope = 'following';

    const conditions = [
      '(p.user_id = @meId OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = @meId))',
      blocks.postVisibilityFilter(req.user.id).sql,
      settings.postVisibilityCondition(),
    ];

    const result = postService.listPosts({
      viewerId: req.user.id,
      conditions,
      params: { meId: req.user.id },
      limit,
      cursor,
    });

    const ctx = feedContext(req.user.id);
    res.json({
      scope,
      ranking: rankingInfo(scope),
      items: result.rows.map((row) => ({
        ...serialize.post(row),
        reason: explainReason(row, scope, req.user.id, ctx),
      })),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

/**
 * GET /feed/for-you
 * Ranked by engagement, freshness and relationship. Reels and videos are
 * ranked alongside posts and articles: there is no kind filter here, unlike the
 * prototype this contract came from.
 */
router.get(
  '/feed/for-you',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeOffsetCursor(req.query.cursor);
    const offset = cursor ? cursor.o : 0;

    const { scored, total } = ranking.forYouFeed({ viewerId: req.user.id, limit, offset });
    const nextOffset = offset + scored.length;

    res.json({
      scope: 'for-you',
      ranking: ranking.rankingInfo(),
      total,
      items: scored.map(({ row, reason }) => ({ ...serialize.post(row), reason })),
      nextCursor: nextOffset < total ? encodeCursor({ o: nextOffset }) : null,
    });
  })
);

/**
 * GET /explore
 * Interest based: the tags on posts you liked, then recent posts carrying them.
 * With no likes yet it falls back to the most liked posts, so a new account is
 * never shown an empty screen.
 */
router.get(
  '/explore',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const topTags = hashtags.likedTagsOf(req.user.id, 5);
    const baseConditions = [blocks.postVisibilityFilter(req.user.id).sql, settings.postVisibilityCondition()];

    if (topTags.length === 0) {
      const rows = postService.listPosts({
        viewerId: req.user.id,
        conditions: [...baseConditions, 'p.user_id <> @meId'],
        params: { meId: req.user.id },
        limit,
        orderBy: 'p.like_count DESC, p.created_at DESC, p.id DESC',
      });
      return res.json({
        basis: 'popular',
        basisDetail: 'No likes yet, so explore falls back to the most liked posts.',
        interestTags: [],
        items: rows.rows.map((row) => ({
          ...serialize.post(row),
          reason: { code: 'popular', label: 'Most liked right now', detail: `${row.like_count} likes` },
        })),
        nextCursor: null,
      });
    }

    const tagParams = {};
    const placeholders = topTags.map((tag, i) => {
      tagParams[`tag${i}`] = tag;
      return `@tag${i}`;
    });

    const rows = postService.listPosts({
      viewerId: req.user.id,
      conditions: [
        ...baseConditions,
        'p.user_id <> @meId',
        `EXISTS (SELECT 1 FROM hashtags h WHERE h.post_id = p.id AND h.tag IN (${placeholders.join(', ')}))`,
      ],
      params: { meId: req.user.id, ...tagParams },
      limit,
      cursor: decodeCursor(req.query.cursor),
    });

    res.json({
      basis: 'interests',
      basisDetail: `Tags taken from posts you liked: ${topTags.map((t) => `#${t}`).join(', ')}`,
      interestTags: topTags,
      items: rows.rows.map((row) => ({
        ...serialize.post(row),
        reason: {
          code: 'interest_tag',
          label: `Matches your interests`,
          detail: `Carries ${topTags.map((t) => `#${t}`).join(', ')}`,
        },
      })),
      nextCursor: rows.nextCursor ? encodeCursor(rows.nextCursor) : null,
    });
  })
);

/**
 * GET /trending?hours=24&category=&city=&limit=
 * Public: it is an aggregate over tags, not per-viewer data.
 */
router.get(
  '/trending',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const hours = Number(req.query.hours || 24);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 30) {
      throw ApiError.badRequest('Invalid hours', [{ path: 'hours', message: 'must be between 1 and 720' }]);
    }
    const category = typeof req.query.category === 'string' && req.query.category ? req.query.category : null;
    const city = typeof req.query.city === 'string' && req.query.city ? req.query.city : null;

    const items = hashtags.trending({ hours, category, city, limit, viewerId: req.user ? req.user.id : null });
    res.json({
      windowHours: hours,
      category,
      city,
      // Counts are scoped to what the caller can see: a tag used only inside a
      // private group is absent for a non-member. Two people can therefore see
      // different counts for the same tag, which is the point.
      scope: req.user ? 'viewer' : 'public',
      note: 'Counts include only posts you can see. Signed out, that is public posts on personal profiles.',
      items: items.map((row, index) => ({ rank: index + 1, tag: row.tag, uses: row.uses })),
    });
  })
);

module.exports = router;
