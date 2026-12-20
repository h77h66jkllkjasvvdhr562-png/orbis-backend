'use strict';

/**
 * The one rule for "can this viewer read this post".
 *
 * Every post read goes through this module. It is not a check a route remembers
 * to add: services/posts.js applies postVisibleSql() inside listPosts,
 * getPostById and repliesTo, and those are the only ways to fetch posts, so a
 * route added tomorrow inherits the rule by construction.
 *
 * A post is visible when all of these hold:
 *   1. it is not deleted;
 *   2. the viewer and the author have not blocked each other (either direction);
 *   3. if it belongs to a group, the group is public or the viewer is an active
 *      member (pending and banned members are not);
 *   4. for a post on a personal profile, the author's post-visibility setting
 *      allows it: public, or the viewer is the author, or they are confirmed
 *      friends. A post inside a group or on a page is NOT governed by the
 *      author's personal setting: a page's public content follows the page, and
 *      a post in a public group follows the group. Otherwise an owner switching
 *      their personal account to friends-only would black out their page.
 *
 * The SQL fragment binds the viewer as @me, which every post query already binds.
 */

const db = require('../db');

const POST_VISIBLE_SQL = `(
  p.deleted_at IS NULL
  -- The trends source switch. A clip the desk published carries its own hidden
  -- flag, and /trends/kill sets it on every clip at once; filtering here means
  -- the source disappears from feeds, profiles, search and direct links in the
  -- same statement that hides it, with no route left to remember.
  AND p.id NOT IN (SELECT post_id FROM worker_clips WHERE post_id IS NOT NULL AND (hidden = 1 OR retired_at IS NOT NULL))
  AND (
    @me IS NULL
    -- A page is a public entity: a personal block does not reach its content.
    -- Blocking a page is a separate feature this build does not have.
    OR p.page_id IS NOT NULL
    OR (
      p.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me)
      AND p.user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)
    )
  )
  AND (
    p.group_id IS NULL
    OR EXISTS (
      SELECT 1 FROM groups_ g
      WHERE g.id = p.group_id
        AND (
          g.is_private = 0
          OR (
            @me IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM group_members gm
              WHERE gm.group_id = g.id AND gm.user_id = @me AND gm.status = 'active'
            )
          )
        )
    )
  )
  AND (
    p.group_id IS NOT NULL
    OR p.page_id IS NOT NULL
    OR u.post_visibility = 'public'
    OR (@me IS NOT NULL AND p.user_id = @me)
    OR (
      @me IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM friend_requests fr
        WHERE fr.status = 'accepted'
          AND fr.pair_key = CASE WHEN @me < p.user_id THEN @me || ':' || p.user_id ELSE p.user_id || ':' || @me END
      )
    )
  )
)`;

/** The fragment, for any query that aliases posts as p and users as u. */
function postVisibleSql() {
  return POST_VISIBLE_SQL;
}

/**
 * Single-post check. Returns the post row when the viewer may read it, null
 * otherwise. Callers turn null into a 404, never a 403: a hidden post should not
 * be distinguishable from a missing one.
 */
const selectVisible = db.prepare(`
  SELECT p.id, p.user_id, p.group_id, p.page_id, p.deleted_at
  FROM posts p JOIN users u ON u.id = p.user_id
  WHERE p.id = @id AND ${POST_VISIBLE_SQL}
`);

function visiblePostRow(postId, viewerId) {
  if (!postId) return null;
  return selectVisible.get({ id: postId, me: viewerId || null }) || null;
}

function canViewPost(postId, viewerId) {
  return Boolean(visiblePostRow(postId, viewerId));
}

/**
 * The filter for anything that is not a post row itself: search documents,
 * hashtag counts, notification targets. Same rule, expressed over a post id.
 */
function visiblePostIdSql(postIdExpression) {
  return `EXISTS (
    SELECT 1 FROM posts p JOIN users u ON u.id = p.user_id
    WHERE p.id = ${postIdExpression} AND ${POST_VISIBLE_SQL}
  )`;
}

module.exports = { postVisibleSql, canViewPost, visiblePostRow, visiblePostIdSql, POST_VISIBLE_SQL };
