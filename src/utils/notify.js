'use strict';

const crypto = require('crypto');
const db = require('../db');
const blocks = require('../services/blocks');

const insert = db.prepare(`
  INSERT INTO notifications (id, user_id, actor_id, type, post_id, comment_id, friend_request_id,
                             event_id, group_id, channel_id, read_at, created_at)
  VALUES (@id, @user_id, @actor_id, @type, @post_id, @comment_id, @friend_request_id,
          @event_id, @group_id, @channel_id, NULL, @created_at)
`);

const selectRecipient = db.prepare(
  'SELECT id, notif_friend_request, notif_like, notif_comment, notif_mention, notif_mute_all FROM users WHERE id = ?'
);

// Which preference column governs which notification type.
const PREF_BY_TYPE = {
  friend_request: 'notif_friend_request',
  friend_accepted: 'notif_friend_request',
  like: 'notif_like',
  comment: 'notif_comment',
  mention: 'notif_mention',
};

/**
 * Create a notification.
 *
 * Dropped, not stored, when:
 *  - the actor is the recipient (your own actions never notify you),
 *  - either side blocked the other,
 *  - the recipient muted all notifications,
 *  - the recipient turned off this type in their notification preferences.
 *
 * type: follow | like | comment | mention | repost | friend_request | friend_accepted
 * and the feature-specific ones (channel_update, dating_match, event_rsvp,
 * group_join_request, group_approved, live_guest), which have no preference
 * column of their own.
 */
function notify({ userId, actorId, type, postId = null, commentId = null, friendRequestId = null, eventId = null, groupId = null, channelId = null }) {
  if (!userId || !actorId || userId === actorId) return null;
  if (blocks.isBlockedEither(userId, actorId)) return null;

  const recipient = selectRecipient.get(userId);
  if (!recipient) return null;
  if (recipient.notif_mute_all) return null;

  const prefColumn = PREF_BY_TYPE[type];
  if (prefColumn && !recipient[prefColumn]) return null;

  const row = {
    id: crypto.randomUUID(),
    user_id: userId,
    actor_id: actorId,
    type,
    post_id: postId,
    comment_id: commentId,
    friend_request_id: friendRequestId,
    event_id: eventId,
    group_id: groupId,
    channel_id: channelId,
    created_at: new Date().toISOString(),
  };
  insert.run(row);
  return row.id;
}

module.exports = { notify };
