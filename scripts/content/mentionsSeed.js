'use strict';

/**
 * Seeded mentions.
 *
 * A mention screen with nothing in it is the same problem as an empty article
 * screen. This writes real mentions into real posts and comments: the handle is
 * appended to the text, the row is written with the character offset, and the
 * mentioned person gets a notification of type mention, exactly as the server
 * would have done if a person had typed it.
 *
 * It never mentions the author of the item, never mentions a blocked account, and
 * never mentions the same person twice in one item.
 */

const crypto = require('crypto');

function seedMentions({ db, rng, idFor }) {
  const insertMention = db.prepare(`
    INSERT OR IGNORE INTO mentions (id, source_type, source_id, user_id, actor_id, position, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertNotification = db.prepare(`
    INSERT OR IGNORE INTO notifications (id, user_id, actor_id, type, post_id, comment_id, friend_request_id, read_at, created_at)
    VALUES (?, ?, ?, 'mention', ?, ?, NULL, ?, ?)
  `);
  const updateComment = db.prepare('UPDATE comments SET content = ? WHERE id = ?');
  const updatePost = db.prepare('UPDATE posts SET content = ? WHERE id = ?');
  const blocked = db.prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)');

  const people = db.prepare('SELECT id, username FROM users WHERE username <> ?').all('ahmed');
  const counts = { comments: 0, posts: 0, notifications: 0 };

  // Comments first: a mention inside a reply is what a real thread looks like.
  const comments = db
    .prepare(
      `SELECT c.id, c.post_id, c.user_id, c.content, c.created_at, p.user_id AS post_author
         FROM comments c JOIN posts p ON p.id = c.post_id
        ORDER BY c.created_at DESC LIMIT 6000`
    )
    .all();
  const commentTargets = rng.sample(comments, Math.min(comments.length, 900));
  for (const row of commentTargets) {
    const candidate = rng.pick(people);
    if (!candidate || candidate.id === row.user_id || candidate.id === row.post_author) continue;
    if (blocked.get(row.user_id, candidate.id, candidate.id, row.user_id)) continue;
    // A mention is not the last word of a sentence. It sits on its own line, the
    // way a tag does on a post, so the sentence ends where the sentence ends.
    const content = `${row.content}\n@${candidate.username}`;
    updateComment.run(content, row.id);
    const position = content.lastIndexOf('@');
    insertMention.run(
      idFor('mention', `c:${row.id}`),
      'comment',
      row.id,
      candidate.id,
      row.user_id,
      position,
      row.created_at
    );
    insertNotification.run(
      idFor('mentionnotif', `c:${row.id}`),
      candidate.id,
      row.user_id,
      row.post_id,
      row.id,
      rng.chance(0.5) ? row.created_at : null,
      row.created_at
    );
    counts.comments += 1;
    counts.notifications += 1;
  }

  // A smaller set of posts, so the mentions list is not only comments.
  const posts = db
    .prepare('SELECT id, user_id, content, created_at FROM posts WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 2000')
    .all();
  for (const row of rng.sample(posts, 140)) {
    const candidate = rng.pick(people);
    if (!candidate || candidate.id === row.user_id) continue;
    if (blocked.get(row.user_id, candidate.id, candidate.id, row.user_id)) continue;
    const content = `${row.content}\n@${candidate.username}`;
    updatePost.run(content, row.id);
    const position = content.lastIndexOf('@');
    insertMention.run(idFor('mention', `p:${row.id}`), 'post', row.id, candidate.id, row.user_id, position, row.created_at);
    insertNotification.run(
      idFor('mentionnotif', `p:${row.id}`),
      candidate.id,
      row.user_id,
      row.id,
      null,
      rng.chance(0.5) ? row.created_at : null,
      row.created_at
    );
    counts.posts += 1;
    counts.notifications += 1;
  }

  return counts;
}

module.exports = { seedMentions };
