'use strict';

/**
 * Server-built context for the assistant.
 *
 * Two rules, enforced here and not in the route:
 *
 *  1. The subject is always the caller. build() takes a subjectId that the route
 *     fills from req.user.id; no request field can name a user, and this module
 *     never reads one. There is no path from a body or a query to another
 *     person's rows.
 *
 *  2. Only rows the caller can already see are assembled, through the same
 *     queries the feeds use: deleted posts excluded, block filters applied in
 *     both directions, and the author's post-visibility setting honoured
 *     (a friends-only post appears only for a confirmed friend). The model
 *     therefore receives nothing the caller could not open in the app.
 *
 * The output is plain text: a short profile block and a capped list of visible
 * posts. Size is capped by both item count and characters, so a large feed does
 * not turn into a large bill.
 */

const db = require('../db');
const postService = require('./posts');
const blocks = require('./blocks');
const settings = require('./settings');

const KINDS = ['none', 'feed', 'profile'];
const DEFAULT_MAX_POSTS = 12;
const HARD_MAX_POSTS = 25;
const MAX_CHARS = 6000;
const MAX_POST_CHARS = 280;

const countFollowers = db.prepare('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?');
const countFollowing = db.prepare('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?');
const countPosts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND deleted_at IS NULL');
const selectMe = db.prepare('SELECT id, username, display_name, bio, created_at FROM users WHERE id = ?');

function clip(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function profileBlock(userId) {
  const me = selectMe.get(userId);
  if (!me) return '';
  const lines = [
    'The signed-in user you are talking to:',
    `- display name: ${me.display_name || me.username}`,
    `- username: @${me.username}`,
    `- bio: ${me.bio ? clip(me.bio, 200) : '(none)'}`,
    `- followers: ${countFollowers.get(userId).n}, following: ${countFollowing.get(userId).n}, posts: ${countPosts.get(userId).n}`,
  ];
  return lines.join('\n');
}

/**
 * Posts the caller can already see in their following feed: their own, plus the
 * people they follow, minus blocked users, minus posts their visibility setting
 * hides. Same three conditions as GET /feed/following.
 */
function visibleFeedPosts(userId, limit) {
  const blockFilter = blocks.postVisibilityFilter(userId);
  const result = postService.listPosts({
    viewerId: userId,
    conditions: [
      '(p.user_id = @meId OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = @meId))',
      blockFilter.sql,
      settings.postVisibilityCondition(),
    ],
    params: { meId: userId, ...blockFilter.params },
    limit,
    cursor: null,
  });
  return result.rows;
}

function feedBlock(rows) {
  if (rows.length === 0) {
    return 'The user follows nobody who has posted yet, and has not posted themselves, so there is no feed content to refer to.';
  }
  const lines = rows.map((row, i) => {
    const who = row.author_username ? `@${row.author_username}` : 'unknown';
    const bits = [`${i + 1}. ${who}: "${clip(row.content, MAX_POST_CHARS)}"`];
    if (row.title) bits.push(`title: ${clip(row.title, 120)}`);
    if (row.category && row.category !== 'general') bits.push(`category: ${row.category}`);
    bits.push(`kind: ${row.kind}`, `${row.like_count} likes`, `${row.comment_count} comments`, `posted ${row.created_at}`);
    return `- ${bits.join(' | ')}`;
  });
  return ['Posts visible to this user in their feed, newest first:', ...lines].join('\n');
}

/**
 * Build the context text for one request.
 *
 * kind:      'none' | 'feed' | 'profile'
 * subjectId: always the authenticated caller's id
 * maxPosts:  optional cap, clamped to HARD_MAX_POSTS
 */
function build({ kind = 'none', subjectId, maxPosts } = {}) {
  if (!KINDS.includes(kind)) {
    throw new Error(`unknown context kind: ${kind}`);
  }
  if (!subjectId) {
    throw new Error('aiContext.build needs a subjectId');
  }
  if (kind === 'none') {
    return { kind, text: '', itemCount: 0 };
  }

  const cap = Math.min(Math.max(Number(maxPosts) || DEFAULT_MAX_POSTS, 1), HARD_MAX_POSTS);
  const parts = [];
  let itemCount = 0;

  if (kind === 'profile') {
    parts.push(profileBlock(subjectId));
    itemCount = 1;
  } else if (kind === 'feed') {
    parts.push(profileBlock(subjectId));
    const rows = visibleFeedPosts(subjectId, cap);
    itemCount = rows.length;
    parts.push(feedBlock(rows));
  }

  let text = parts.filter(Boolean).join('\n\n');
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS)}\n[context truncated]`;

  return { kind, text, itemCount };
}

module.exports = { build, KINDS, MAX_CHARS };
