'use strict';

/**
 * Communities - PROVISIONAL.
 *
 * Designed from the `communities` and `community_members` tables in the spec
 * file, which is where the file stops describing behaviour: the tables say a
 * community has a name and an owner, and that membership carries a role. The
 * behaviour here follows the line in feature_priorities.md (communities are the
 * larger container above groups) and the conventions the rest of this server
 * already uses for groups, so nothing invented a new shape.
 *
 * Roles: the creator is `owner`; the owner may promote a member to `moderator`
 * and back. Only the owner deletes the community. Posts carry `community_id`,
 * so deleting a community deletes other people's posts with it: that is why the
 * delete is preceded by `GET /communities/:id/delete-impact`, which the client
 * uses to show "this deletes N posts" before the user confirms.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const postService = require('../services/posts');
const serialize = require('../utils/serialize');

const router = express.Router();

const selectCommunity = db.prepare('SELECT * FROM communities WHERE id = ?');
const selectMember = db.prepare('SELECT role FROM community_members WHERE community_id = ? AND user_id = ?');
const countRoles = db.prepare('SELECT role, COUNT(*) AS n FROM community_members WHERE community_id = ? GROUP BY role');
const selectUser = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?');
const selectByHandle = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE username = ? COLLATE NOCASE');

function userJson(id) {
  const row = selectUser.get(id);
  return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
}

function roles(communityId) {
  const out = { owner: 0, moderator: 0, member: 0 };
  for (const row of countRoles.all(communityId)) out[row.role] = row.n;
  return out;
}

function communityJson(row, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    owner: userJson(row.owner_id),
    createdAt: row.created_at,
    roles: roles(row.id),
    ...extra,
  };
}

function findCommunity(id) {
  const row = selectCommunity.get(id);
  if (!row) throw ApiError.notFound('No such community', 'COMMUNITY_NOT_FOUND');
  return row;
}

function assertOwner(row, userId) {
  if (row.owner_id !== userId) {
    throw ApiError.forbidden('Only the owner can do that', 'NOT_COMMUNITY_OWNER');
  }
}

function assertModerator(row, userId) {
  const member = selectMember.get(row.id, userId);
  if (row.owner_id !== userId && (!member || member.role !== 'moderator')) {
    throw ApiError.forbidden('Only the owner or a moderator can do that', 'NOT_COMMUNITY_MODERATOR');
  }
}

/** A block hides the community from both sides: 404, not 403, so it does not confirm it exists. */
function assertNotBlocked(row, viewerId) {
  if (viewerId) blocks.assertNotBlocked(viewerId, row.owner_id);
}

function resolveUser(handle) {
  const row = selectUser.get(handle) || selectByHandle.get(handle);
  if (!row) throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
  return row;
}

/** POST /communities */
router.post(
  '/communities',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(s.object({ name: s.string({ min: 1, max: 120 }) }), req.body || {});
    const row = {
      id: crypto.randomUUID(),
      name: body.name.trim(),
      owner_id: req.user.id,
      created_at: new Date().toISOString(),
    };
    db.transaction(() => {
      db.prepare('INSERT INTO communities (id, name, owner_id, created_at) VALUES (@id, @name, @owner_id, @created_at)').run(row);
      db.prepare('INSERT INTO community_members (community_id, user_id, role) VALUES (?, ?, ?)').run(row.id, req.user.id, 'owner');
    })();
    res.status(201).json({ community: communityJson(row) });
  })
);

/** GET /communities?mine=1&q=&cursor=&limit= */
router.get(
  '/communities',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;

    const where = [];
    const bind = { limit: limit + 1, me: viewerId };
    if (req.query.q) {
      where.push('c.name LIKE @q');
      bind.q = `%${String(req.query.q)}%`;
    }
    if (req.query.mine === '1') {
      if (!viewerId) throw ApiError.unauthorized('Sign in to list your communities', 'AUTH_REQUIRED');
      where.push('c.id IN (SELECT community_id FROM community_members WHERE user_id = @me)');
    }
    if (viewerId) {
      where.push(
        'c.owner_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = @me) AND c.owner_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = @me)'
      );
    }
    if (cursor) {
      where.push('(c.created_at < @cc OR (c.created_at = @cc AND c.id < @ci))');
      bind.cc = cursor.c;
      bind.ci = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT c.* FROM communities c ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY c.created_at DESC, c.id DESC LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => communityJson(row, { myRole: viewerId ? (selectMember.get(row.id, viewerId) || {}).role || null : null })),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /communities/:id */
router.get(
  '/communities/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertNotBlocked(row, viewerId);
    const exclusion = blocks.userExclusion(viewerId, 'user_id');
    const members = db
      .prepare(
        `SELECT user_id, role FROM community_members
          WHERE community_id = @communityId AND ${exclusion.sql}
          ORDER BY rowid ASC LIMIT 100`
      )
      .all({ communityId: row.id, ...exclusion.params })
      .map((m) => ({ role: m.role, user: userJson(m.user_id) }))
      .filter((m) => m.user);
    res.json({
      community: communityJson(row, {
        myRole: viewerId ? (selectMember.get(row.id, viewerId) || {}).role || null : null,
        members,
      }),
    });
  })
);

/** PATCH /communities/:id - owner or moderator renames it. */
router.patch(
  '/communities/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    assertModerator(row, req.user.id);
    const body = assertValid(s.object({ name: s.string({ min: 1, max: 120 }) }), req.body || {});
    db.prepare('UPDATE communities SET name = ? WHERE id = ?').run(body.name.trim(), row.id);
    res.json({ community: communityJson(selectCommunity.get(row.id)) });
  })
);

/**
 * GET /communities/:id/delete-impact - owner only.
 *
 * Deleting a community deletes every post written inside it, which is other
 * people's content. The client shows this count and asks before calling DELETE.
 */
router.get(
  '/communities/:id/delete-impact',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    assertOwner(row, req.user.id);
    const posts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE community_id = ?').get(row.id).n;
    const members = db.prepare('SELECT COUNT(*) AS n FROM community_members WHERE community_id = ?').get(row.id).n;
    res.json({ communityId: row.id, posts, members, irreversible: true });
  })
);

/** DELETE /communities/:id - owner only. Its posts go with it. */
router.delete(
  '/communities/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    assertOwner(row, req.user.id);
    const posts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE community_id = ?').get(row.id).n;
    const members = db.prepare('SELECT COUNT(*) AS n FROM community_members WHERE community_id = ?').get(row.id).n;
    db.prepare('DELETE FROM communities WHERE id = ?').run(row.id);
    res.json({ deleted: true, communityId: row.id, postsDeleted: posts, membersDeleted: members });
  })
);

/** POST /communities/:id/join */
router.post(
  '/communities/:id/join',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    assertNotBlocked(row, req.user.id);
    db.prepare('INSERT OR IGNORE INTO community_members (community_id, user_id, role) VALUES (?, ?, ?)').run(row.id, req.user.id, 'member');
    res.json({ communityId: row.id, role: selectMember.get(row.id, req.user.id).role, roles: roles(row.id) });
  })
);

/** POST /communities/:id/leave - the owner cannot leave, they delete it. */
router.post(
  '/communities/:id/leave',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    if (row.owner_id === req.user.id) {
      throw ApiError.forbidden('The owner cannot leave their own community. Delete it instead.', 'OWNER_CANNOT_LEAVE');
    }
    const info = db.prepare('DELETE FROM community_members WHERE community_id = ? AND user_id = ?').run(row.id, req.user.id);
    res.json({ left: info.changes > 0, communityId: row.id, roles: roles(row.id) });
  })
);

/** PATCH /communities/:id/members/:userId - owner promotes or demotes. */
router.patch(
  '/communities/:id/members/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    assertOwner(row, req.user.id);
    const user = resolveUser(req.params.userId);
    blocks.assertNotBlocked(req.user.id, user.id);
    blocks.assertNotBlocked(user.id, row.owner_id);
    const body = assertValid(s.object({ role: s.oneOf(['moderator', 'member']) }), req.body || {});
    if (user.id === row.owner_id) {
      throw ApiError.badRequest('The owner already has the owner role', [{ path: 'userId', message: 'is the owner' }]);
    }
    const member = selectMember.get(row.id, user.id);
    if (!member) throw ApiError.notFound('That user is not in this community', 'NOT_IN_COMMUNITY');
    db.prepare('UPDATE community_members SET role = ? WHERE community_id = ? AND user_id = ?').run(body.role, row.id, user.id);
    res.json({ communityId: row.id, userId: user.id, role: body.role, roles: roles(row.id) });
  })
);

/** GET /communities/:id/posts - the community's posts, through the one visibility predicate. */
router.get(
  '/communities/:id/posts',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const row = findCommunity(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertNotBlocked(row, viewerId);

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const blockFilter = viewerId ? blocks.postVisibilityFilter(viewerId) : { sql: '1 = 1', params: {} };

    const result = postService.listPosts({
      viewerId,
      conditions: ['p.community_id = @communityId', blockFilter.sql, viewerId ? settings.postVisibilityCondition() : '1 = 1'],
      params: { communityId: row.id, ...blockFilter.params, meId: viewerId },
      limit,
      cursor,
    });

    res.json({
      communityId: row.id,
      items: result.rows.map((post) => serialize.post(post)),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

module.exports = router;
