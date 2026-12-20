'use strict';

/**
 * Mentions.
 *
 * A post or a comment that says @mai_elkholy creates a row here, at write time,
 * in the same transaction as the item. Reading the text later would be cheaper
 * and wrong in two ways: a renamed handle would rewrite history, and a mention of
 * someone you blocked would reappear the moment the block was lifted.
 *
 * The rules, in one place:
 *  - a handle is @ followed by the characters a username can contain, matched
 *    case-insensitively;
 *  - at most ten mentions per item, duplicates collapsed;
 *  - mentioning yourself creates nothing;
 *  - a mention across a block creates nothing, in either direction;
 *  - a mention of someone who cannot read the item creates nothing, so a private
 *    post does not leak the existence of its text to a stranger;
 *  - an unknown handle is left as plain text and never fails the write.
 */

const crypto = require('crypto');
const db = require('../db');
const blocks = require('./blocks');
const visibility = require('./visibility');
const { notify } = require('../utils/notify');

const MAX_MENTIONS = 10;

// A username is [a-z0-9._] (see usernameFor), so the handle ends at the first
// character outside that set. Unicode-safe because the text around it is Arabic.
const HANDLE_RE = /@([a-z0-9._]{2,30})/gi;

const selectUserByUsername = db.prepare('SELECT id, username, post_visibility FROM users WHERE username = ? COLLATE NOCASE');
const insertMention = db.prepare(`
  INSERT OR IGNORE INTO mentions (id, source_type, source_id, user_id, actor_id, position, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const selectForSource = db.prepare(
  `SELECT m.user_id, m.actor_id, m.position, m.created_at, u.username, u.display_name
     FROM mentions m JOIN users u ON u.id = m.user_id
    WHERE m.source_type = ? AND m.source_id = ?
    ORDER BY m.position ASC`
);
const selectForUser = db.prepare(
  `SELECT m.id, m.source_type, m.source_id, m.created_at, m.actor_id,
          u.username AS actor_username, u.display_name AS actor_display_name, u.avatar_url AS actor_avatar_url
     FROM mentions m JOIN users u ON u.id = m.actor_id
    WHERE m.user_id = ? AND m.created_at < ?
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ?`
);

/** Handles in a piece of text, with the character offset of the @. */
function extract(text) {
  if (!text) return [];
  const found = [];
  const seen = new Set();
  HANDLE_RE.lastIndex = 0;
  let match;
  while ((match = HANDLE_RE.exec(String(text))) !== null) {
    const username = match[1].toLowerCase();
    if (seen.has(username)) continue;
    seen.add(username);
    found.push({ username, index: match.index, length: match[0].length });
    if (found.length >= MAX_MENTIONS) break;
  }
  return found;
}

/**
 * Write the mention rows for one item and notify each mentioned person.
 *
 * Call inside the same transaction as the item. Returns the rows written.
 */
function record({ sourceType, sourceId, actorId, text, postId = null, commentId = null, now = null, canSee = null }) {
  if (!['post', 'comment'].includes(sourceType)) throw new Error(`unknown mention source ${sourceType}`);
  const createdAt = now || new Date().toISOString();
  const rows = [];
  for (const handle of extract(text)) {
    const user = selectUserByUsername.get(handle.username);
    if (!user) continue; // unknown handle stays plain text
    if (user.id === actorId) continue; // mentioning yourself does nothing
    if (blocks.isBlockedEither(actorId, user.id)) continue;
    if (canSee && !canSee(user.id)) continue; // cannot read it, so not mentioned by it
    const info = insertMention.run(crypto.randomUUID(), sourceType, sourceId, user.id, actorId, handle.index, createdAt);
    if (info.changes !== 1) continue; // already mentioned in this item
    rows.push({ userId: user.id, username: user.username, createdAt });
    notify({ userId: user.id, actorId, type: 'mention', postId, commentId });
  }
  return rows;
}

/** Mentions of one item, in the order they appear. */
function forItem(sourceType, sourceId) {
  return selectForSource.all(sourceType, sourceId).map((row) => ({
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    // Character offset of the @ in the item's text, so the client styles the
    // exact span instead of running its own parser over Arabic.
    index: row.position,
  }));
}

/** Mentions of a person, newest first, cursor paged. */
function forUser(userId, { before = null, limit = 20 } = {}) {
  const rows = selectForUser.all(userId, before || '9999-12-31T23:59:59.999Z', limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    items: page.map((row) => ({
      id: row.id,
      sourceType: row.source_type,
      sourceId: row.source_id,
      createdAt: row.created_at,
      actor: {
        id: row.actor_id,
        username: row.actor_username,
        displayName: row.actor_display_name,
        avatarUrl: row.actor_avatar_url,
      },
    })),
    nextCursor: hasMore && page.length ? page[page.length - 1].created_at : null,
  };
}

/** Whether a user can read a post, using the same rule every read path uses. */
function canSeePost(postId, userId) {
  return visibility.canViewPost(postId, userId);
}

module.exports = { extract, record, forItem, forUser, canSeePost, MAX_MENTIONS };
