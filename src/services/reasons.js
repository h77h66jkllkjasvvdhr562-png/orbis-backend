'use strict';

const db = require('../db');
const friends = require('./friends');

// ---------------------------------------------------------------------------
// Feed explanations.
// The ranking is deliberately simple: a scope filter, then newest first. The
// reason attached to every item is derived from the same filter that let the
// item through, so the label cannot drift from the actual behaviour.
// ---------------------------------------------------------------------------

const SCOPE_RULES = {
  friends:
    'Your posts plus posts written by people you are mutually friends with. Nothing else is included and nothing is re-ranked by engagement.',
  following:
    'Your posts plus posts written by people you follow. Nothing else is included and nothing is re-ranked by engagement.',
  global: 'Every post from everyone. No relationship filter and no engagement scoring.',
  reels: 'Every post with kind=reel, from everyone. No relationship filter and no engagement scoring.',
};

function feedContext(viewerId) {
  const followedIds = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(viewerId).map((r) => r.following_id)
  );
  return { friendIds: new Set(friends.friendIdsOf(viewerId)), followedIds };
}

/**
 * @returns {{code: string, label: string, detail: string}}
 * code is one of own_post | friend_post | followed_author | recent
 */
function explainReason(row, scope, viewerId, ctx) {
  if (row.user_id === viewerId) {
    return { code: 'own_post', label: 'Your post', detail: 'You wrote this' };
  }
  if (scope === 'friends' && ctx.friendIds.has(row.user_id)) {
    return {
      code: 'friend_post',
      label: `From ${row.author_display_name}, a friend`,
      detail: 'You and this author are mutual friends',
    };
  }
  if (scope === 'following' && ctx.followedIds.has(row.user_id)) {
    return {
      code: 'followed_author',
      label: `From ${row.author_display_name}, who you follow`,
      detail: 'You follow this author',
    };
  }
  return {
    code: 'recent',
    label: `Recent from ${row.author_display_name}`,
    detail: scope === 'reels' ? 'Newest reels from everyone, no personalisation' : 'Everyone in this scope, newest first',
  };
}

function rankingInfo(scope) {
  return {
    order: 'newest_first',
    scoring: 'none',
    scope,
    scopeRule: SCOPE_RULES[scope],
    note:
      'Ordered by creation time, newest first. There is no engagement, popularity or interest scoring in this build; the reason on each item names the filter that included it.',
    reasonCodes: ['own_post', 'friend_post', 'followed_author', 'recent'],
  };
}


module.exports = { SCOPE_RULES, feedContext, explainReason, rankingInfo };
