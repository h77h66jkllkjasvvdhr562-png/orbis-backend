'use strict';

/**
 * Account settings and the policy checks that give them teeth.
 * A setting that is only stored is a lie, so every policy here is enforced on
 * the path it governs, not just returned by the API.
 */

const db = require('../db');
const { ApiError } = require('../utils/errors');
const friends = require('./friends');

const DEFAULT_SETTINGS = {
  postVisibility: 'public',
  friendRequestPolicy: 'everyone',
  messagePolicy: 'everyone',
};

const DEFAULT_NOTIFICATION_PREFS = {
  friendRequest: true,
  like: true,
  comment: true,
  muteAll: false,
};

function settingsOf(user) {
  if (!user) return { ...DEFAULT_SETTINGS };
  return {
    postVisibility: user.post_visibility || DEFAULT_SETTINGS.postVisibility,
    friendRequestPolicy: user.friend_request_policy || DEFAULT_SETTINGS.friendRequestPolicy,
    messagePolicy: user.message_policy || DEFAULT_SETTINGS.messagePolicy,
  };
}

function notificationPrefsOf(user) {
  if (!user) return { ...DEFAULT_NOTIFICATION_PREFS };
  return {
    friendRequest: user.notif_friend_request === undefined ? true : !!user.notif_friend_request,
    like: user.notif_like === undefined ? true : !!user.notif_like,
    comment: user.notif_comment === undefined ? true : !!user.notif_comment,
    muteAll: user.notif_mute_all === undefined ? false : !!user.notif_mute_all,
  };
}

/** Throws 403 when the target's friend-request policy refuses this requester. */
function assertCanFriendRequest(requester, target) {
  const policy = (target && target.friend_request_policy) || 'everyone';

  if (policy === 'nobody') {
    throw new ApiError(
      403,
      'FRIEND_REQUESTS_DISABLED',
      'This user does not accept friend requests.',
      undefined,
      { policy }
    );
  }

  if (policy === 'friends_of_friends') {
    const mine = new Set(friends.friendIdsOf(requester.id));
    const mutual = friends.friendIdsOf(target.id).some((id) => mine.has(id));
    if (!mutual) {
      throw new ApiError(
        403,
        'FRIEND_REQUESTS_FRIENDS_OF_FRIENDS',
        'This user only accepts friend requests from friends of friends.',
        undefined,
        { policy }
      );
    }
  }
}

/** Throws 403 when the recipient's message policy refuses this sender. */
function assertCanMessage(sender, recipient) {
  const policy = (recipient && recipient.message_policy) || 'everyone';

  if (policy === 'nobody') {
    throw new ApiError(403, 'MESSAGES_DISABLED', 'This user does not accept direct messages.', undefined, {
      policy,
    });
  }

  if (policy === 'friends' && !friends.areFriends(sender.id, recipient.id)) {
    throw new ApiError(
      403,
      'MESSAGES_FRIENDS_ONLY',
      'This user only accepts messages from friends.',
      undefined,
      { policy }
    );
  }
}

/**
 * Can the viewer see this post? Own posts always; public posts always; posts
 * from a friends-only account only when the two are mutual friends.
 */
function canSeePost(viewerId, postRow) {
  if (!viewerId || !postRow) return false;
  // One rule, one place. This used to be a second copy that ignored groups and
  // pages, so a page post went dark when its owner switched to friends-only.
  return require('./visibility').canViewPost(postRow.id, viewerId);
}

/**
 * SQL fragment for post queries, evaluated against posts p and users u.
 *
 * The personal setting governs posts on a personal profile only: a post in a
 * group or on a page follows its container, so an owner switching to
 * friends-only does not black out their page. Kept as a function because many
 * list routes already call it, but it now states the same rule as
 * services/visibility.js.
 */
function postVisibilityCondition() {
  return `(p.group_id IS NOT NULL OR p.page_id IS NOT NULL OR u.post_visibility = 'public' OR p.user_id = @meId OR EXISTS (
    SELECT 1 FROM friend_requests fr
    WHERE fr.status = 'accepted'
      AND fr.pair_key = CASE WHEN @meId < p.user_id THEN @meId || ':' || p.user_id ELSE p.user_id || ':' || @meId END
  ))`;
}

const updateSettingsStmt = db.prepare(`
  UPDATE users SET
    post_visibility = COALESCE(@post_visibility, post_visibility),
    friend_request_policy = COALESCE(@friend_request_policy, friend_request_policy),
    message_policy = COALESCE(@message_policy, message_policy),
    updated_at = @updated_at
  WHERE id = @id
`);

function updateSettings(userId, patch) {
  updateSettingsStmt.run({
    id: userId,
    post_visibility: patch.postVisibility || null,
    friend_request_policy: patch.friendRequestPolicy || null,
    message_policy: patch.messagePolicy || null,
    updated_at: new Date().toISOString(),
  });
  return settingsOf(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
}

const updatePrefsStmt = db.prepare(`
  UPDATE users SET
    notif_friend_request = COALESCE(@friend_request, notif_friend_request),
    notif_like = COALESCE(@like, notif_like),
    notif_comment = COALESCE(@comment, notif_comment),
    notif_mute_all = COALESCE(@mute_all, notif_mute_all),
    updated_at = @updated_at
  WHERE id = @id
`);

function updateNotificationPrefs(userId, patch) {
  updatePrefsStmt.run({
    id: userId,
    friend_request: patch.friendRequest === undefined ? null : patch.friendRequest ? 1 : 0,
    like: patch.like === undefined ? null : patch.like ? 1 : 0,
    comment: patch.comment === undefined ? null : patch.comment ? 1 : 0,
    mute_all: patch.muteAll === undefined ? null : patch.muteAll ? 1 : 0,
    updated_at: new Date().toISOString(),
  });
  return notificationPrefsOf(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
}

module.exports = {
  DEFAULT_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
  settingsOf,
  notificationPrefsOf,
  assertCanFriendRequest,
  assertCanMessage,
  canSeePost,
  postVisibilityCondition,
  updateSettings,
  updateNotificationPrefs,
};
