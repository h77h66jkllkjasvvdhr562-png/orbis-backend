'use strict';

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const attribution = require('../worker/attribution');
const postService = require('../services/posts');
const feedmix = require('../worker/feedmix');
const profile = require('../worker/profile');
const friends = require('../services/friends');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const search = require('../services/search');
const hashtags = require('../services/hashtags');
const mentions = require('../services/mentions');
const { feedContext, explainReason, rankingInfo } = require('../services/reasons');
const { notify } = require('../utils/notify');
const { createPost, audienceFor } = require('../services/createPost');
const visibility = require('../services/visibility');

const router = express.Router();

const MEDIA_URL_RE = /^(\/uploads\/[A-Za-z0-9._-]+|https?:\/\/[^\s]+)$/;

const selectPost = db.prepare('SELECT * FROM posts WHERE id = ?');
const insertPost = db.prepare(`
  INSERT INTO posts (
    id, user_id, content, media_url, media_type, kind, title, duration_sec, series_name,
    parent_id, quote_of, lat, lng, category, city, like_count, comment_count, created_at, updated_at
  ) VALUES (
    @id, @user_id, @content, @media_url, @media_type, @kind, @title, @duration_sec, @series_name,
    @parent_id, @quote_of, @lat, @lng, @category, @city, 0, 0, @created_at, @updated_at
  )
`);


const createSchema = s.object({
  content: s.optional(s.string({ max: 20000, trim: false })),
  mediaUrl: s.optional(s.string({ max: 500, pattern: MEDIA_URL_RE, patternMessage: 'must be an /uploads/... path or an http(s) URL' })),
  mediaType: s.optional(s.oneOf(['image', 'video'])),
  kind: s.optional(s.oneOf(['post', 'reel', 'video', 'article'])),
  title: s.optional(s.string({ max: 200, trim: false })),
  durationSec: s.optional(s.int({ min: 0, max: 86400 })),
  seriesName: s.optional(s.string({ max: 100 })),
  parentId: s.optional(s.string({ min: 1, max: 64 })),
  quoteOf: s.optional(s.string({ min: 1, max: 64 })),
  lat: s.optional(s.number({ min: -90, max: 90 })),
  lng: s.optional(s.number({ min: -180, max: 180 })),
  category: s.optional(s.string({ max: 40 })),
  city: s.optional(s.string({ max: 60 })),
  communityId: s.optional(s.string({ min: 1, max: 64 })),
  placeId: s.optional(s.string({ min: 1, max: 64 })),
  coauthors: s.optional(s.array(s.username(), { max: 5 })),
});

/** POST /posts */
router.post(
  '/posts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});

    // A post inside a community is written by a member, and a post attached to a
    // place names a place that exists. Without these checks the four routes that
    // read community_id and place_id could never be fed, and a deletion gate
    // would always report zero.
    if (body.communityId) {
      const community = db.prepare('SELECT id, owner_id FROM communities WHERE id = ?').get(body.communityId);
      if (!community) throw ApiError.notFound('No such community', 'COMMUNITY_NOT_FOUND');
      const member = db
        .prepare('SELECT 1 AS ok FROM community_members WHERE community_id = ? AND user_id = ?')
        .get(community.id, req.user.id);
      if (!member) throw ApiError.forbidden('Join the community before posting in it', 'NOT_COMMUNITY_MEMBER');
      blocks.assertNotBlocked(req.user.id, community.owner_id);
    }
    if (body.placeId) {
      const place = db.prepare('SELECT id FROM places WHERE id = ?').get(body.placeId);
      if (!place) throw ApiError.notFound('No such place', 'PLACE_NOT_FOUND');
    }
    // Validation, insert, hashtags, search index and notifications all live in
    // services/createPost.js, so a post made inside a group or on a page is the
    // same object as one made from the composer.
    const container = body.communityId || body.placeId
      ? { communityId: body.communityId || null, placeId: body.placeId || null }
      : null;
    const audience = audienceFor({ userId: req.user.id, container });
    const postId = createPost({ userId: req.user.id, body, container });
    const created = postService.getPostById(postId, req.user.id);
    res.status(201).json({
      post: serialize.post(created, { coauthors: postService.coauthorsOf(postId), audience }),
      audience,
    });
  })
);

/**
 * GET /posts/audience?groupId=&pageId=
 *
 * The composer asks this before publishing. It answers who will see the post and,
 * when the container is wider than the author's own setting, a sentence the app
 * must show before the post goes out.
 */
router.get(
  '/posts/audience',
  requireAuth,
  asyncHandler(async (req, res) => {
    const container = {};
    if (req.query.groupId) container.groupId = String(req.query.groupId);
    if (req.query.pageId) container.pageId = String(req.query.pageId);
    res.json({ audience: audienceFor({ userId: req.user.id, container: Object.keys(container).length ? container : null }) });
  })
);

/** GET /feed?cursor=&limit=&scope=following|global */
router.get(
  '/feed',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const requested = req.query.scope;
    const scope = ['global', 'friends', 'following'].includes(requested) ? requested : 'following';

    const conditions = [];
    const params = { meId: req.user.id };

    if (scope === 'following') {
      conditions.push(
        '(p.user_id = @meId OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = @meId))'
      );
    }

    if (scope === 'friends') {
      // Your posts plus the posts of people you are mutually friends with.
      conditions.push(
        `(p.user_id = @meId OR p.user_id IN (
           SELECT CASE WHEN requester_id = @meId THEN addressee_id ELSE requester_id END
           FROM friend_requests
           WHERE status = 'accepted' AND (requester_id = @meId OR addressee_id = @meId)
         ))`
      );
    }

    // Never show posts from a blocked pair, and respect friends-only accounts.
    conditions.push(blocks.postVisibilityFilter(req.user.id).sql);
    conditions.push(settings.postVisibilityCondition());

    // The global scroll goes through the mixer: relevance minus sameness, with a
    // cap on how long one subject or one kind may run. Following and friends
    // keep their own order, because that order is the relationship.
    const mixed = scope === 'global' || req.query.mix === '1';
    const result = mixed
      ? feedmix.page({
          listPosts: postService.listPosts,
          getById: (id) => postService.getPostById(id, req.user.id),
          conditions,
          params,
          viewerId: req.user.id,
          limit,
          cursor,
          affinities: profile.affinities(req.user.id),
        })
      : postService.listPosts({ viewerId: req.user.id, conditions, params, limit, cursor });

    const ctx = feedContext(req.user.id);
    res.json({
      scope,
      ranking: rankingInfo(scope),
      ...(mixed ? { mix: result.mix } : {}),
      items: result.rows.map((row) => {
        const post = serialize.post(row);
        // A post the trends desk published carries its source: a clip's creator
        // or a news item's outlet, with the link back to the original.
        const source = attribution.forPost(row.id);
        const club = attribution.clubForPost(row.id);
        return {
          ...post,
          ...(source ? { source } : {}),
          ...(club ? { club } : {}),
          reason: explainReason(row, scope, req.user.id, ctx),
        };
      }),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

/** GET /reels */
router.get(
  '/reels',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);

    const result = postService.listPosts({
      viewerId: req.user.id,
      conditions: [
        "p.kind = 'reel'",
        blocks.postVisibilityFilter(req.user.id).sql,
        settings.postVisibilityCondition(),
      ],
      params: { meId: req.user.id },
      limit,
      cursor,
    });

    const ctx = feedContext(req.user.id);
    res.json({
      ranking: rankingInfo('reels'),
      items: result.rows.map((row) => {
        const post = serialize.post(row);
        // A clip the trends desk published carries who made it and where it
        // came from, as a field as well as in the caption text.
        const source = attribution.forPost(row.id);
        const club = attribution.clubForPost(row.id);
        return {
          ...post,
          ...(source ? { source } : {}),
          ...(club ? { club } : {}),
          reason: explainReason(row, 'reels', req.user.id, ctx),
        };
      }),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

/** GET /posts/:id */
router.get(
  '/posts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = postService.getPostById(req.params.id, req.user.id);
    if (!row) throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');
    // A page post is exempt from a personal block: blocking a business owner must
    // not empty the business. The visibility rule itself already exempts it.
    const blockedRelevant = row.page_id ? false : blocks.isBlockedEither(req.user.id, row.user_id);
    if (blockedRelevant || !settings.canSeePost(req.user.id, row)) {
      // Same answer as a missing post: a block or a friends-only account should
      // not be distinguishable from "this post does not exist".
      throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');
    }

    // The spec records a view when a post is opened (one row per viewer).
    db.prepare('INSERT OR IGNORE INTO post_views (post_id, viewer_id, created_at) VALUES (?, ?, ?)').run(
      row.id,
      req.user.id,
      new Date().toISOString()
    );

    const replies = postService.repliesTo(row.id, req.user.id);
    const quoted = row.quote_of ? postService.getPostById(row.quote_of, req.user.id) : null;

    res.json({
      post: serialize.post(row, {
        coauthors: postService.coauthorsOf(row.id),
        tags: hashtags.tagsOf(row.id),
        quotedPost: quoted ? serialize.post(quoted) : null,
      }),
      replies: replies.map((reply) => serialize.post(reply)),
    });
  })
);

/** DELETE /posts/:id - author only, soft delete. */
router.delete(
  '/posts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = selectPost.get(req.params.id);
    if (!row || row.deleted_at) throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');
    if (row.user_id !== req.user.id) {
      throw ApiError.forbidden('Only the author can delete this post', 'NOT_POST_AUTHOR');
    }
    db.prepare('UPDATE posts SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      new Date().toISOString(),
      row.id
    );
    search.removePostDocs(row.id);
    res.status(204).end();
  })
);

const likeTx = db.transaction((postId, userId) => {
  const info = db
    .prepare('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)')
    .run(postId, userId, new Date().toISOString());
  if (info.changes > 0) {
    db.prepare('UPDATE posts SET like_count = like_count + 1 WHERE id = ?').run(postId);
  }
  return info.changes > 0;
});

const unlikeTx = db.transaction((postId, userId) => {
  const info = db.prepare('DELETE FROM likes WHERE post_id = ? AND user_id = ?').run(postId, userId);
  if (info.changes > 0) {
    db.prepare('UPDATE posts SET like_count = MAX(like_count - 1, 0) WHERE id = ?').run(postId);
  }
  return info.changes > 0;
});

function activePost(id, viewerId) {
  const row = selectPost.get(id);
  if (!row || row.deleted_at) throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');
  if (viewerId) {
    const full = postService.getPostById(id, viewerId);
    if (!full) throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');
    // A page post is exempt from a personal block, for the same reason the
    // visibility rule exempts it.
    const blockedRelevant = row.page_id ? false : blocks.isBlockedEither(viewerId, row.user_id);
    if (blockedRelevant || !settings.canSeePost(viewerId, full)) {
      throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');
    }
  }
  return row;
}

/**
 * GET /posts/:id/likes - who liked this post, newest first.
 *
 * Additive: the count was already on the post, and a screen that shows a count
 * with no way to see the people is a dead end. Same cursor shape as every other
 * list here. Two rules, both from the one predicate: a post the viewer may not
 * read answers 404 rather than listing its likers, and anyone who has blocked the
 * viewer, or whom the viewer has blocked, is filtered out of the list where the
 * rows are selected.
 */
router.get(
  '/posts/:id/likes',
  requireAuth,
  asyncHandler(async (req, res) => {
    const post = activePost(req.params.id, req.user.id);

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const exclusion = blocks.userExclusion(req.user.id, 'l.user_id');

    const where = ['l.post_id = @postId', exclusion.sql];
    const bind = { postId: post.id, limit: limit + 1, ...exclusion.params };
    if (cursor) {
      where.push('(l.created_at < @cc OR (l.created_at = @cc AND l.user_id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT l.user_id, l.created_at,
                u.username, u.display_name, u.avatar_url
           FROM likes l JOIN users u ON u.id = l.user_id
          WHERE ${where.join(' AND ')}
          ORDER BY l.created_at DESC, l.user_id DESC
          LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      postId: post.id,
      likeCount: db.prepare('SELECT COUNT(*) AS n FROM likes WHERE post_id = ?').get(post.id).n,
      items: page.map((row) => ({
        id: row.user_id,
        username: row.username,
        displayName: row.display_name,
        avatarUrl: row.avatar_url,
        likedAt: row.created_at,
      })),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.user_id }) : null,
    });
  })
);

/** POST /posts/:id/like - idempotent. */
router.post(
  '/posts/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const post = activePost(req.params.id, req.user.id);
    const created = likeTx(post.id, req.user.id);
    if (created) notify({ userId: post.user_id, actorId: req.user.id, type: 'like', postId: post.id });

    const likeCount = db.prepare('SELECT like_count FROM posts WHERE id = ?').get(post.id).like_count;
    res.json({ liked: true, created, postId: post.id, likeCount });
  })
);

/** DELETE /posts/:id/like - idempotent. */
router.delete(
  '/posts/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const post = activePost(req.params.id, req.user.id);
    const removed = unlikeTx(post.id, req.user.id);
    const likeCount = db.prepare('SELECT like_count FROM posts WHERE id = ?').get(post.id).like_count;
    res.json({ liked: false, removed, postId: post.id, likeCount });
  })
);

const repostTx = db.transaction((postId, userId) => {
  const info = db
    .prepare('INSERT OR IGNORE INTO reposts (post_id, user_id, created_at) VALUES (?, ?, ?)')
    .run(postId, userId, new Date().toISOString());
  return info.changes > 0;
});

/** POST /posts/:id/repost - idempotent. The spec has no un-repost route. */
router.post(
  '/posts/:id/repost',
  requireAuth,
  asyncHandler(async (req, res) => {
    const post = activePost(req.params.id, req.user.id);
    const created = repostTx(post.id, req.user.id);
    if (created) notify({ userId: post.user_id, actorId: req.user.id, type: 'repost', postId: post.id });

    const repostCount = db.prepare('SELECT COUNT(*) AS n FROM reposts WHERE post_id = ?').get(post.id).n;
    res.json({ reposted: true, created, postId: post.id, repostCount });
  })
);

const bookmarkTx = db.transaction((postId, userId) => {
  const info = db
    .prepare('INSERT OR IGNORE INTO bookmarks (post_id, user_id, created_at) VALUES (?, ?, ?)')
    .run(postId, userId, new Date().toISOString());
  return info.changes > 0;
});

/** POST /posts/:id/bookmark - idempotent. */
router.post(
  '/posts/:id/bookmark',
  requireAuth,
  asyncHandler(async (req, res) => {
    const post = activePost(req.params.id, req.user.id);
    const created = bookmarkTx(post.id, req.user.id);
    const bookmarkCount = db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE post_id = ?').get(post.id).n;
    res.json({ bookmarked: true, created, postId: post.id, bookmarkCount });
  })
);

/** GET /me/bookmarks - newest saved first. */
router.get(
  '/me/bookmarks',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const bind = { me: req.user.id, limit: limit + 1 };
    let cursorClause = '';
    if (cursor) {
      cursorClause = 'AND (b.created_at < @cc OR (b.created_at = @cc AND p.id < @ci))';
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT ${postService.POST_COLUMNS}, b.created_at AS bookmarked_at
         FROM bookmarks b
         JOIN posts p ON p.id = b.post_id
         JOIN users u ON u.id = p.user_id
         ${postService.POST_JOINS}
         WHERE b.user_id = @me AND ${visibility.postVisibleSql()} ${cursorClause}
         ORDER BY b.created_at DESC, p.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => serialize.post(row, { bookmarkedAt: row.bookmarked_at })),
      nextCursor: hasMore && last ? encodeCursor({ c: last.bookmarked_at, i: last.id }) : null,
    });
  })
);

const coauthorSchema = s.object({ accept: s.boolean() });

/** POST /posts/:id/coauthor-response - the invited coauthor accepts or declines. */
router.post(
  '/posts/:id/coauthor-response',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(coauthorSchema, req.body || {});
    const post = db.prepare('SELECT * FROM posts WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!post) throw ApiError.notFound('Post not found', 'POST_NOT_FOUND');

    const invite = db
      .prepare('SELECT * FROM post_coauthors WHERE post_id = ? AND user_id = ?')
      .get(post.id, req.user.id);
    if (!invite) throw ApiError.notFound('You are not invited to this post', 'NOT_A_COAUTHOR');
    if (invite.status !== 'pending') {
      throw new ApiError(409, 'COAUTHOR_ALREADY_ANSWERED', `You already ${invite.status} this invitation.`);
    }

    const status = body.accept ? 'accepted' : 'declined';
    db.prepare('UPDATE post_coauthors SET status = ? WHERE post_id = ? AND user_id = ?').run(status, post.id, req.user.id);

    res.json({
      postId: post.id,
      status,
      coauthors: postService.coauthorsOf(post.id),
    });
  })
);

const COMMENT_SELECT = `
  SELECT c.id, c.post_id, c.parent_comment_id, c.content, c.created_at,
         u.id AS author_id, u.username AS author_username,
         u.display_name AS author_display_name, u.avatar_url AS author_avatar_url,
         parent.user_id AS parent_user_id,
         (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = c.id) AS like_count,
         (SELECT COUNT(*) FROM comment_likes cl2 WHERE cl2.comment_id = c.id AND cl2.user_id = @viewerId) AS liked_by_me
  FROM comments c
  JOIN users u ON u.id = c.user_id
  LEFT JOIN comments parent ON parent.id = c.parent_comment_id
`;

/** GET /posts/:id/comments */
router.get(
  '/posts/:id/comments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const post = activePost(req.params.id, req.user.id);

    const bind = { postId: post.id, limit: limit + 1, viewerId: req.user.id };
    let cursorClause = '';
    if (cursor) {
      cursorClause = 'AND (c.created_at < @cc OR (c.created_at = @cc AND c.id < @ci))';
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `${COMMENT_SELECT}
         WHERE c.post_id = @postId AND c.deleted_at IS NULL ${cursorClause}
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => serialize.comment(row)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

const commentSchema = s.object({
  content: s.string({ min: 1, max: 1000, trim: false }),
  // Optional and additive: a reply says which comment it answers. A comment that
  // names the person above it but carries no link is a comment naming a stranger.
  parentCommentId: s.optional(s.string({ min: 1, max: 64 })),
});

/** POST /posts/:id/comments */
router.post(
  '/posts/:id/comments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const post = activePost(req.params.id, req.user.id);
    const body = assertValid(commentSchema, req.body || {});
    const content = body.content.trim();
    if (!content) {
      throw ApiError.validation('Comment cannot be empty', [{ path: 'content', message: 'cannot be blank' }]);
    }

    // A reply has to answer a comment on this same post, and a comment that is gone
    // cannot be answered. Checked before anything is written.
    let parentId = null;
    if (body.parentCommentId) {
      const parent = db
        .prepare('SELECT id, post_id, deleted_at FROM comments WHERE id = ?')
        .get(body.parentCommentId);
      if (!parent || parent.deleted_at) {
        throw ApiError.notFound('The comment being replied to does not exist', 'PARENT_COMMENT_NOT_FOUND');
      }
      if (parent.post_id !== post.id) {
        throw ApiError.validation('A reply must be on the same post as the comment it answers', [
          { path: 'parentCommentId', message: 'belongs to another post' },
        ]);
      }
      parentId = parent.id;
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        'INSERT INTO comments (id, post_id, user_id, parent_comment_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(id, post.id, req.user.id, parentId, content, now);
      db.prepare('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?').run(post.id);
      // Same transaction as the comment: a mention either exists with the
      // comment or does not exist at all.
      mentions.record({
        sourceType: 'comment',
        sourceId: id,
        actorId: req.user.id,
        text: content,
        postId: post.id,
        commentId: id,
        now,
        canSee: (viewerId) => visibility.canViewPost(post.id, viewerId),
      });
    })();

    search.indexComment(id);
    notify({ userId: post.user_id, actorId: req.user.id, type: 'comment', postId: post.id, commentId: id });

    const row = db.prepare(`${COMMENT_SELECT} WHERE c.id = @id`).get({ viewerId: req.user.id, id });
    res.status(201).json({ comment: serialize.comment(row) });
  })
);

/**
 * A comment a viewer may not see answers 404 rather than accepting a like: the same
 * visibility and block predicate the read path uses, applied before anything is
 * written.
 */
function activeComment(id, viewerId) {
  const row = db.prepare('SELECT c.*, p.user_id AS post_author_id FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ?').get(id);
  if (!row || row.deleted_at) throw ApiError.notFound('Comment not found', 'COMMENT_NOT_FOUND');
  activePost(row.post_id, viewerId);
  return row;
}

const likeCommentTx = db.transaction((commentId, userId) => {
  const info = db
    .prepare('INSERT OR IGNORE INTO comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)')
    .run(commentId, userId, new Date().toISOString());
  return info.changes > 0;
});

const unlikeCommentTx = db.transaction((commentId, userId) =>
  db.prepare('DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?').run(commentId, userId).changes > 0
);

const commentLikeCount = (id) => db.prepare('SELECT COUNT(*) AS n FROM comment_likes WHERE comment_id = ?').get(id).n;

/** POST /comments/:id/like - idempotent. */
router.post(
  '/comments/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const comment = activeComment(req.params.id, req.user.id);
    const created = likeCommentTx(comment.id, req.user.id);
    if (created && comment.user_id !== req.user.id) {
      notify({
        userId: comment.user_id,
        actorId: req.user.id,
        type: 'like',
        postId: comment.post_id,
        commentId: comment.id,
      });
    }
    res.json({ liked: true, created, commentId: comment.id, likeCount: commentLikeCount(comment.id) });
  })
);

/** DELETE /comments/:id/like - idempotent. */
router.delete(
  '/comments/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const comment = activeComment(req.params.id, req.user.id);
    const removed = unlikeCommentTx(comment.id, req.user.id);
    res.json({ liked: false, removed, commentId: comment.id, likeCount: commentLikeCount(comment.id) });
  })
);

/** DELETE /comments/:id - comment author or post author. */
router.delete(
  '/comments/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = db
      .prepare(
        `SELECT c.*, p.user_id AS post_author_id
         FROM comments c JOIN posts p ON p.id = c.post_id
         WHERE c.id = ?`
      )
      .get(req.params.id);

    if (!row || row.deleted_at) throw ApiError.notFound('Comment not found', 'COMMENT_NOT_FOUND');

    const isCommentAuthor = row.user_id === req.user.id;
    const isPostAuthor = row.post_author_id === req.user.id;
    if (!isCommentAuthor && !isPostAuthor) {
      throw ApiError.forbidden('Only the comment author or the post author can delete this comment', 'NOT_ALLOWED');
    }

    db.transaction(() => {
      db.prepare('UPDATE comments SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
      db.prepare('UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?').run(row.post_id);
    })();
    search.removeDoc(row.id);

    res.status(204).end();
  })
);

module.exports = router;
