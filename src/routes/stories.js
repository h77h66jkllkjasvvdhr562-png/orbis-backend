'use strict';

/**
 * Stories: 24 hour posts, optionally limited to close friends.
 * Routes 27 to 30 in CONTRACT.md.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const blocks = require('../services/blocks');

const router = express.Router();

const STORY_TTL_HOURS = 24;
const MEDIA_URL_RE = /^(\/uploads\/[A-Za-z0-9._-]+|https?:\/\/[^\s]+)$/;

function storyJson(row) {
  return {
    id: row.id,
    author: {
      id: row.author_id,
      username: row.username,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
    },
    content: row.content,
    mediaUrl: row.media_url,
    mediaType: row.media_type,
    closeFriendsOnly: !!row.close_friends_only,
    createdAt: row.created_at,
    expiresAt: new Date(new Date(row.created_at).getTime() + STORY_TTL_HOURS * 3600000).toISOString(),
    viewCount: row.view_count === undefined ? undefined : row.view_count,
  };
}

const createSchema = s.object({
  content: s.optional(s.string({ max: 500, trim: false })),
  mediaUrl: s.optional(s.string({ max: 500, pattern: MEDIA_URL_RE, patternMessage: 'must be an /uploads/... path or an http(s) URL' })),
  mediaType: s.optional(s.oneOf(['image', 'video'])),
  closeFriendsOnly: s.optional(s.boolean()),
});

/** POST /stories */
router.post(
  '/stories',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const content = (body.content || '').trim();
    if (!content && !body.mediaUrl) {
      throw ApiError.validation('A story needs text or media', [
        { path: 'content', message: 'provide content, mediaUrl, or both' },
      ]);
    }

    const row = {
      id: crypto.randomUUID(),
      author_id: req.user.id,
      content,
      media_url: body.mediaUrl || null,
      media_type: body.mediaType || (body.mediaUrl ? 'image' : null),
      close_friends_only: body.closeFriendsOnly ? 1 : 0,
      created_at: new Date().toISOString(),
    };
    db.prepare(
      `INSERT INTO stories (id, author_id, content, media_url, media_type, close_friends_only, created_at)
       VALUES (@id, @author_id, @content, @media_url, @media_type, @close_friends_only, @created_at)`
    ).run(row);

    const withAuthor = db
      .prepare(
        `SELECT s.*, u.username, u.display_name, u.avatar_url
         FROM stories s JOIN users u ON u.id = s.author_id WHERE s.id = ?`
      )
      .get(row.id);

    res.status(201).json({ story: storyJson(withAuthor) });
  })
);

/**
 * GET /stories
 * Last 24 hours from you and the people you follow. A close-friends-only story
 * is only returned to the author and to accounts on their close friends list.
 */
router.get(
  '/stories',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cutoff = new Date(Date.now() - STORY_TTL_HOURS * 3600000).toISOString();

    const rows = db
      .prepare(
        `SELECT s.*, u.username, u.display_name, u.avatar_url,
                (SELECT COUNT(*) FROM story_views v WHERE v.story_id = s.id) AS view_count
         FROM stories s JOIN users u ON u.id = s.author_id
         WHERE s.created_at >= @cutoff
           AND (s.author_id = @me OR s.author_id IN (SELECT following_id FROM follows WHERE follower_id = @me))
           AND s.author_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
           AND s.author_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)
           AND (
             s.close_friends_only = 0
             OR s.author_id = @me
             OR EXISTS (SELECT 1 FROM close_friends cf WHERE cf.owner_id = s.author_id AND cf.friend_id = @me)
           )
         ORDER BY s.created_at DESC
         LIMIT @limit`
      )
      .all({ cutoff, me: req.user.id, limit });

    res.json({ ttlHours: STORY_TTL_HOURS, items: rows.map(storyJson) });
  })
);

/** POST /stories/:id/view */
router.post(
  '/stories/:id/view',
  requireAuth,
  asyncHandler(async (req, res) => {
    const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
    if (!story) throw ApiError.notFound('Story not found', 'STORY_NOT_FOUND');
    if (story.author_id !== req.user.id) {
      blocks.assertNotBlocked(req.user.id, story.author_id, 'You cannot view this story');
      // Same rule GET /stories applies: you see a story because you follow the
      // author, and a close-friends story only if you are on that list. Without
      // this, a stranger could record a view and appear in the author's viewer
      // list for a story they were never meant to see.
      // You see a story because you follow the author OR because you are on their
      // close-friends list; a close-friends story additionally requires the list.
      // The list has to be enough on its own: someone on it who does not follow
      // the author is still someone the author chose.
      const follows = db
        .prepare('SELECT 1 AS x FROM follows WHERE follower_id = ? AND following_id = ?')
        .get(req.user.id, story.author_id);
      const close = db
        .prepare('SELECT 1 AS x FROM close_friends WHERE owner_id = ? AND friend_id = ?')
        .get(story.author_id, req.user.id);
      if (story.close_friends_only) {
        if (!close) throw ApiError.notFound('Story not found', 'STORY_NOT_FOUND');
      } else if (!follows && !close) {
        throw ApiError.notFound('Story not found', 'STORY_NOT_FOUND');
      }
    }

    const info = db
      .prepare('INSERT OR IGNORE INTO story_views (story_id, viewer_id, created_at) VALUES (?, ?, ?)')
      .run(story.id, req.user.id, new Date().toISOString());

    const viewCount = db.prepare('SELECT COUNT(*) AS n FROM story_views WHERE story_id = ?').get(story.id).n;
    res.json({ storyId: story.id, viewed: true, created: info.changes > 0, viewCount });
  })
);

/** GET /stories/:id/viewers - the author only. */
router.get(
  '/stories/:id/viewers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
    if (!story) throw ApiError.notFound('Story not found', 'STORY_NOT_FOUND');
    if (story.author_id !== req.user.id) {
      throw ApiError.forbidden('Only the author can see who viewed a story', 'NOT_STORY_AUTHOR');
    }

    const rows = db
      .prepare(
        `SELECT u.*, v.created_at AS viewed_at
         FROM story_views v JOIN users u ON u.id = v.viewer_id
         WHERE v.story_id = ?
         ORDER BY v.created_at DESC`
      )
      .all(story.id);

    res.json({
      storyId: story.id,
      viewCount: rows.length,
      items: rows.map((row) => serialize.publicUser(row, { viewedAt: row.viewed_at })),
    });
  })
);

module.exports = router;
