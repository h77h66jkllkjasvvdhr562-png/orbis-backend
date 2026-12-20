'use strict';

/** Convert database rows into the JSON shapes the Android app consumes. */

const mentions = require('../services/mentions');

/**
 * Mentions of one item, read from the mentions table rather than parsed out of
 * the text: the table is the record of who was mentioned when the item was
 * written, and a renamed handle must not rewrite it.
 */
function mentionsOf(sourceType, sourceId) {
  try {
    return mentions.forItem(sourceType, sourceId);
  } catch (err) {
    return [];
  }
}

function user(row, extra = {}) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    avatarUrl: row.avatar_url,
    // Additive, and the reason is honesty: a URL alone cannot tell a client
    // whether it is a photograph or a generated initials tile, and a screen that
    // cannot tell shows a letter where it expects a face.
    avatarKind: row.avatar_url ? (/initials-/.test(row.avatar_url) ? 'initials' : 'photo') : 'none',
    email: row.email || undefined,
    phone: row.phone || undefined,
    createdAt: row.created_at,
    ...extra,
  };
}

/** Public profile: no email/phone. */
function publicUser(row, extra = {}) {
  const out = user(row, extra);
  if (out) {
    delete out.email;
    delete out.phone;
  }
  return out;
}

function author(row, prefix = 'author_') {
  return {
    id: row[`${prefix}id`],
    username: row[`${prefix}username`],
    displayName: row[`${prefix}display_name`],
    avatarUrl: row[`${prefix}avatar_url`],
  };
}

function post(row, extra = {}) {
  return {
    id: row.id,
    kind: row.kind,
    content: row.content,
    mediaUrl: row.media_url,
    mediaType: row.media_type,
    likeCount: row.like_count,
    commentCount: row.comment_count,
    createdAt: row.created_at,
    author: author(row),
    likedByMe: row.liked_by_me === 1 || row.liked_by_me === true,
    visibility: row.post_visibility || 'public',
    title: row.title || '',
    durationSec: row.duration_sec || 0,
    series: row.series_name || '',
    parentId: row.parent_id || null,
    quoteOf: row.quote_of || null,
    location: row.lat !== null && row.lat !== undefined && row.lng !== null && row.lng !== undefined
      ? { lat: row.lat, lng: row.lng }
      : null,
    category: row.category || 'general',
    city: row.city || '',
    groupId: row.group_id || null,
    pageId: row.page_id || null,
    // Additive: which community and which place a post sits in. Without these a
    // client can render a community feed but cannot tell which community a post
    // in a mixed list belongs to, and the export cannot rebuild membership.
    communityId: row.community_id || null,
    placeId: row.place_id || null,
    repostCount: row.repost_count || 0,
    replyCount: row.reply_count || 0,
    viewCount: row.view_count || 0,
    bookmarkedByMe: row.bookmarked_by_me === 1 || row.bookmarked_by_me === true,
    repostedByMe: row.reposted_by_me === 1 || row.reposted_by_me === true,
    // Additive: who this post mentions, with the character span of the handle so
    // the client can style the exact text without a second parser.
    mentions: row.mentions || mentionsOf('post', row.id),
    ...extra,
  };
}

function comment(row) {
  return {
    id: row.id,
    postId: row.post_id,
    // Null on a top-level comment. Additive: clients that ignore it are unaffected.
    parentCommentId: row.parent_comment_id || null,
    replyToUserId: row.parent_user_id || null,
    // Additive: a comment can be liked, and a screen that shows a count with no way
    // to act on it is a dead end.
    likeCount: row.like_count || 0,
    likedByMe: Boolean(row.liked_by_me),
    content: row.content,
    createdAt: row.created_at,
    author: author(row),
    mentions: row.mentions || mentionsOf('comment', row.id),
  };
}

function notification(row) {
  return {
    id: row.id,
    type: row.type,
    postId: row.post_id || null,
    commentId: row.comment_id || null,
    friendRequestId: row.friend_request_id || null,
    // The thing the notification is about, so the client can write a sentence
    // rather than "حضر حدث" with no event named.
    eventId: row.event_id || null,
    groupId: row.group_id || null,
    channelId: row.channel_id || null,
    readAt: row.read_at || null,
    createdAt: row.created_at,
    actor: row.actor_id
      ? {
          id: row.actor_id,
          username: row.actor_username,
          displayName: row.actor_display_name,
          avatarUrl: row.actor_avatar_url,
        }
      : null,
  };
}

module.exports = { user, publicUser, post, comment, notification, author };
