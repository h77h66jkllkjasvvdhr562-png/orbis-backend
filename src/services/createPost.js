'use strict';

/**
 * One place that creates a post, so a post made inside a group or on a page is
 * the same object as a post made from the composer: same validation, same
 * hashtags, same search row, same notifications.
 *
 * container: { groupId } | { pageId } | { communityId } | { placeId } | null
 */

const crypto = require('crypto');
const db = require('../db');
const { ApiError } = require('../utils/errors');
const hashtags = require('./hashtags');
const search = require('./search');
const blocks = require('./blocks');
const visibility = require('./visibility');
const { notify } = require('../utils/notify');
const mentions = require('./mentions');

const insertPost = db.prepare(`
  INSERT INTO posts (
    id, user_id, content, media_url, media_type, kind, title, duration_sec, series_name,
    parent_id, quote_of, lat, lng, category, city, group_id, page_id, community_id, place_id,
    like_count, comment_count, created_at, updated_at
  ) VALUES (
    @id, @user_id, @content, @media_url, @media_type, @kind, @title, @duration_sec, @series_name,
    @parent_id, @quote_of, @lat, @lng, @category, @city, @group_id, @page_id, @community_id, @place_id,
    0, 0, @created_at, @updated_at
  )
`);

const selectActivePost = db.prepare('SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL');
const selectPostOwner = db.prepare('SELECT user_id FROM posts WHERE id = ?');
const selectUserByUsername = db.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE');
const insertCoauthor = db.prepare(
  'INSERT OR IGNORE INTO post_coauthors (post_id, user_id, status, created_at) VALUES (?, ?, ?, ?)'
);

/**
 * Validate and create one post. Throws ApiError on bad input, exactly as the
 * composer route always has.
 */
/**
 * Who will be able to read a post the user is about to publish, and whether the
 * container is wider than the author's own setting. A friends-only account
 * posting into a public group is published to everyone, and the only signal that
 * person ever gave was the opposite, so the client has to be able to warn them
 * before they press publish.
 */
function audienceFor({ userId, container = null }) {
  const author = db.prepare('SELECT post_visibility FROM users WHERE id = ?').get(userId);
  const own = (author && author.post_visibility) || 'public';

  if (container && container.pageId) {
    const page = db.prepare('SELECT name FROM pages WHERE id = ?').get(container.pageId);
    return {
      audience: 'page',
      visibleTo: 'everyone',
      container: { type: 'page', id: container.pageId, name: page ? page.name : null },
      warning:
        own === 'friends'
          ? `Your account shares with friends only, but a page post is public: this will be visible to everyone.`
          : null,
    };
  }

  if (container && container.groupId) {
    const group = db.prepare('SELECT name, is_private FROM groups_ WHERE id = ?').get(container.groupId);
    const isPrivate = Boolean(group && group.is_private);
    return {
      audience: isPrivate ? 'private_group' : 'public_group',
      visibleTo: isPrivate ? 'group members' : 'everyone',
      container: { type: 'group', id: container.groupId, name: group ? group.name : null, private: isPrivate },
      warning:
        own === 'friends' && !isPrivate
          ? `Your account shares with friends only, but this post goes into a public group: it will be visible to everyone.`
          : null,
    };
  }

  return {
    audience: own === 'friends' ? 'friends' : 'public',
    visibleTo: own === 'friends' ? 'your friends' : 'everyone',
    container: null,
    warning: null,
  };
}

function createPost({ userId, body = {}, container = null }) {
  const content = (body.content || '').trim();
  const kind = body.kind || 'post';

  if (!content && !body.mediaUrl) {
    throw ApiError.validation('A post needs text or media', [
      { path: 'content', message: 'provide content, mediaUrl, or both' },
    ]);
  }
  if (kind === 'reel' && !body.mediaUrl) {
    throw ApiError.validation('A reel needs media', [{ path: 'mediaUrl', message: 'is required for reels' }]);
  }
  if (kind === 'article' && !content) {
    throw ApiError.validation('An article needs text', [{ path: 'content', message: 'is required for articles' }]);
  }
  if (kind !== 'article' && content.length > 2000) {
    throw ApiError.validation('Post is too long', [{ path: 'content', message: 'max 2000 characters' }]);
  }
  // Replying to or quoting a post you cannot read is refused, and it is refused
  // as "does not exist": a hidden post must not be distinguishable from a
  // missing one, and it must not notify its author either.
  if (body.parentId && !visibility.canViewPost(body.parentId, userId)) {
    throw ApiError.notFound('The post you are replying to does not exist', 'PARENT_POST_NOT_FOUND');
  }
  if (body.quoteOf && !visibility.canViewPost(body.quoteOf, userId)) {
    throw ApiError.notFound('The post you are quoting does not exist', 'QUOTED_POST_NOT_FOUND');
  }

  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(),
    user_id: userId,
    content,
    media_url: body.mediaUrl || null,
    media_type: body.mediaType || (body.mediaUrl ? 'image' : null),
    kind,
    title: body.title || '',
    duration_sec: body.durationSec || 0,
    series_name: body.seriesName || '',
    parent_id: body.parentId || null,
    quote_of: body.quoteOf || null,
    lat: body.lat === undefined ? null : body.lat,
    lng: body.lng === undefined ? null : body.lng,
    category: body.category || 'general',
    city: body.city || '',
    group_id: (container && container.groupId) || null,
    page_id: (container && container.pageId) || null,
    community_id: (container && container.communityId) || null,
    place_id: (container && container.placeId) || null,
    created_at: now,
    updated_at: now,
  };

  const coauthors = [];
  if (body.coauthors && body.coauthors.length) {
    for (const username of body.coauthors) {
      const user = selectUserByUsername.get(username);
      if (!user) {
        throw ApiError.notFound(`No such user: @${username}`, 'COAUTHOR_NOT_FOUND');
      }
      if (user.id === userId) continue;
      blocks.assertNotBlocked(userId, user.id, `You cannot collaborate with @${username}`);
      coauthors.push(user);
    }
  }

  insertPost.run(row);
  hashtags.saveTags(row.id, `${content} ${row.title}`, row.category, row.city);
  // Mentions are written here, with the post, not parsed off the text when
  // somebody reads it later.
  mentions.record({
    sourceType: 'post',
    sourceId: row.id,
    actorId: userId,
    text: `${content} ${row.title || ''}`,
    postId: row.id,
    now,
    canSee: (viewerId) => visibility.canViewPost(row.id, viewerId),
  });
  search.indexPost(row.id);

  for (const coauthor of coauthors) {
    insertCoauthor.run(row.id, coauthor.id, 'pending', now);
    notify({ userId: coauthor.id, actorId: userId, type: 'coauthor_invite', postId: row.id });
  }
  if (row.parent_id) {
    const parent = selectPostOwner.get(row.parent_id);
    if (parent) notify({ userId: parent.user_id, actorId: userId, type: 'comment', postId: row.id });
  }
  if (row.quote_of) {
    const quoted = selectPostOwner.get(row.quote_of);
    if (quoted) notify({ userId: quoted.user_id, actorId: userId, type: 'quote', postId: row.id });
  }

  return row.id;
}

module.exports = { createPost, audienceFor };
