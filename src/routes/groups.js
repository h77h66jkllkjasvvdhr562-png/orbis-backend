'use strict';

/**
 * Groups - PROVISIONAL.
 *
 * Designed from the tables in the spec (`groups_`, `group_members`) plus the
 * priority line that people join groups to find others with the same hobby, work
 * or area. See PROVISIONAL.md for what the missing file might have said
 * differently.
 *
 * Visibility: a public group is readable by anyone; a private group is readable
 * only by an active member. A pending member sees the group card but not its
 * content, and a banned user cannot re-join until an admin unbans them.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');
const serialize = require('../utils/serialize');
const postService = require('../services/posts');
const blocks = require('../services/blocks');
const settings = require('../services/settings');
const { createPost, audienceFor } = require('../services/createPost');
const { notify } = require('../utils/notify');

const router = express.Router();

const selectGroup = db.prepare('SELECT * FROM groups_ WHERE id = ?');
const selectMember = db.prepare('SELECT * FROM group_members WHERE group_id = ? AND user_id = ?');
const countActive = db.prepare("SELECT COUNT(*) AS n FROM group_members WHERE group_id = ? AND status = 'active'");
const selectUser = db.prepare('SELECT id, username, display_name FROM users WHERE id = ?');
const selectUserByHandle = db.prepare('SELECT id, username, display_name FROM users WHERE username = ? COLLATE NOCASE');

const upsertMember = db.prepare(`
  INSERT INTO group_members (group_id, user_id, status) VALUES (?, ?, ?)
  ON CONFLICT(group_id, user_id) DO UPDATE SET status = excluded.status
`);
const deleteMember = db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?');

function groupJson(row, viewerId) {
  const member = viewerId ? selectMember.get(row.id, viewerId) : null;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    private: !!row.is_private,
    adminId: row.admin_id,
    createdAt: row.created_at,
    memberCount: countActive.get(row.id).n,
    myStatus: member ? member.status : null,
  };
}

function findGroup(id) {
  const group = selectGroup.get(id);
  if (!group) throw ApiError.notFound('No such group', 'GROUP_NOT_FOUND');
  return group;
}

function membership(groupId, userId) {
  return userId ? selectMember.get(groupId, userId) : null;
}

/** Can this viewer read the group's content at all? */
function canView(group, userId) {
  if (!group.is_private) return true;
  const member = membership(group.id, userId);
  return Boolean(member && member.status === 'active');
}

function assertCanView(group, userId) {
  if (!canView(group, userId)) {
    throw ApiError.forbidden('This group is private. Only members can see it.', 'GROUP_PRIVATE');
  }
}

function assertActiveMember(group, userId) {
  const member = membership(group.id, userId);
  if (!member || member.status !== 'active') {
    throw ApiError.forbidden('You are not a member of this group', 'NOT_A_GROUP_MEMBER');
  }
}

function assertAdmin(group, userId) {
  if (group.admin_id !== userId) {
    throw ApiError.forbidden('Only the group admin can do that', 'NOT_GROUP_ADMIN');
  }
}

const createSchema = s.object({
  name: s.string({ min: 1, max: 80 }),
  description: s.optional(s.string({ max: 500, trim: false })),
  private: s.optional(s.boolean()),
});

const updateSchema = s.object({
  name: s.optional(s.string({ min: 1, max: 80 })),
  description: s.optional(s.string({ max: 500, trim: false })),
  private: s.optional(s.boolean()),
});

/** POST /groups */
router.post(
  '/groups',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(createSchema, req.body || {});
    const row = {
      id: crypto.randomUUID(),
      name: body.name.trim(),
      description: (body.description || '').trim(),
      admin_id: req.user.id,
      is_private: body.private ? 1 : 0,
      created_at: new Date().toISOString(),
    };
    const tx = db.transaction(() => {
      db.prepare(
        'INSERT INTO groups_ (id, name, description, admin_id, is_private, created_at) VALUES (@id, @name, @description, @admin_id, @is_private, @created_at)'
      ).run(row);
      upsertMember.run(row.id, req.user.id, 'active');
    });
    tx();
    res.status(201).json({ group: groupJson(row, req.user.id) });
  })
);

/** GET /groups?q=&mine=1&cursor=&limit= */
router.get(
  '/groups',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const mine = req.query.mine === '1' || req.query.mine === 'true';

    const where = [];
    const bind = { me: viewerId, limit: limit + 1 };

    if (mine) {
      if (!viewerId) throw ApiError.unauthorized('Sign in to list your groups');
      where.push("EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = @me AND m.status = 'active')");
    } else {
      where.push("(g.is_private = 0 OR (@me IS NOT NULL AND EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = @me AND m.status = 'active')))");
    }

    if (req.query.q) {
      where.push('(g.name LIKE @q OR g.description LIKE @q)');
      bind.q = `%${String(req.query.q).slice(0, 80)}%`;
    }
    if (cursor) {
      where.push('(g.created_at < @cursorCreatedAt OR (g.created_at = @cursorCreatedAt AND g.id < @cursorId))');
      bind.cursorCreatedAt = cursor.c;
      bind.cursorId = cursor.i;
    }

    const rows = db
      .prepare(
        `SELECT g.* FROM groups_ g WHERE ${where.join(' AND ')} ORDER BY g.created_at DESC, g.id DESC LIMIT @limit`
      )
      .all(bind);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => groupJson(row, viewerId)),
      nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
    });
  })
);

/** GET /groups/:id */
router.get(
  '/groups/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertCanView(group, viewerId);
    res.json({ group: groupJson(group, viewerId) });
  })
);

/** PATCH /groups/:id - admin only. */
router.patch(
  '/groups/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertAdmin(group, req.user.id);
    const body = assertValid(updateSchema, req.body || {});

    const next = {
      name: body.name === undefined ? group.name : body.name.trim(),
      description: body.description === undefined ? group.description : body.description.trim(),
      is_private: body.private === undefined ? group.is_private : body.private ? 1 : 0,
    };
    db.prepare('UPDATE groups_ SET name = ?, description = ?, is_private = ? WHERE id = ?').run(
      next.name,
      next.description,
      next.is_private,
      group.id
    );
    res.json({ group: groupJson(selectGroup.get(group.id), req.user.id) });
  })
);

/** DELETE /groups/:id - admin only. The group's posts go with it. */
router.delete(
  '/groups/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertAdmin(group, req.user.id);
    const posts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE group_id = ?').get(group.id).n;
    db.prepare('DELETE FROM groups_ WHERE id = ?').run(group.id);
    res.json({ deleted: true, groupId: group.id, postsDeleted: posts });
  })
);

/**
 * GET /groups/:id/delete-impact - admin only.
 *
 * Deleting a group deletes the posts written inside it, which is other people's
 * content. A count in the delete response is too late: the client must be able
 * to show "this deletes N posts" and get a real confirmation before calling
 * DELETE. This route is what that dialog reads.
 */
router.get(
  '/groups/:id/delete-impact',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertAdmin(group, req.user.id);
    const posts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE group_id = ?').get(group.id).n;
    const comments = db
      .prepare(
        'SELECT COUNT(*) AS n FROM comments c JOIN posts p ON p.id = c.post_id WHERE p.group_id = ?'
      )
      .get(group.id).n;
    const members = db.prepare('SELECT COUNT(*) AS n FROM group_members WHERE group_id = ?').get(group.id).n;
    res.json({
      groupId: group.id,
      posts,
      comments,
      members,
      warning: `Deleting this group deletes ${posts} post(s) and ${comments} comment(s) written by its members. This cannot be undone.`,
    });
  })
);

/** POST /groups/:id/join - active on a public group, pending on a private one. */
router.post(
  '/groups/:id/join',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    const existing = membership(group.id, req.user.id);

    if (existing && existing.status === 'banned') {
      throw ApiError.forbidden('You are banned from this group', 'GROUP_BANNED');
    }
    if (existing && existing.status === 'active') {
      return res.json({ status: 'active', alreadyMember: true, groupId: group.id });
    }
    if (existing && existing.status === 'pending') {
      return res.json({ status: 'pending', alreadyMember: true, groupId: group.id });
    }

    const status = group.is_private ? 'pending' : 'active';
    upsertMember.run(group.id, req.user.id, status);
    if (status === 'pending') {
      notify({ userId: group.admin_id, actorId: req.user.id, type: 'group_join_request' });
    }
    return res.json({ status, alreadyMember: false, groupId: group.id });
  })
);

/** POST /groups/:id/leave - the admin cannot leave, only delete or hand over. */
router.post(
  '/groups/:id/leave',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    if (group.admin_id === req.user.id) {
      throw ApiError.forbidden(
        'The admin cannot leave their own group. Delete the group instead.',
        'ADMIN_CANNOT_LEAVE'
      );
    }
    const member = membership(group.id, req.user.id);
    if (!member) return res.json({ left: false, status: null, groupId: group.id });
    deleteMember.run(group.id, req.user.id);
    res.json({ left: true, status: null, groupId: group.id });
  })
);

/** GET /groups/:id/members?status=&cursor=&limit= - members only. */
router.get(
  '/groups/:id/members',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertActiveMember(group, req.user.id);

    const limit = parseLimit(req.query.limit);
    const status = ['active', 'pending', 'banned'].includes(req.query.status) ? req.query.status : 'active';
    const after = req.query.cursor ? decodeCursor(req.query.cursor) : null;

    const bind = { groupId: group.id, status, limit: limit + 1 };
    let sql =
      'SELECT gm.rowid AS rid, gm.status, u.id, u.username, u.display_name, u.avatar_url FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = @groupId AND gm.status = @status';
    if (after) {
      sql += ' AND gm.rowid > @after';
      bind.after = after.r;
    }
    sql += ' ORDER BY gm.rowid ASC LIMIT @limit';

    const rows = db.prepare(sql).all(bind);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.json({
      items: page.map((row) => ({
        status: row.status,
        user: { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url },
      })),
      nextCursor: hasMore && last ? encodeCursor({ r: last.rid }) : null,
    });
  })
);

/** Resolve :userId by id or username, 404 otherwise. */
function targetUser(handle) {
  const user = selectUser.get(handle) || selectUserByHandle.get(handle);
  if (!user) throw ApiError.notFound('No such user', 'USER_NOT_FOUND');
  return user;
}

/** POST /groups/:id/members/:userId/approve - admin only, pending -> active. */
router.post(
  '/groups/:id/members/:userId/approve',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertAdmin(group, req.user.id);
    const user = targetUser(req.params.userId);
    const member = membership(group.id, user.id);
    if (!member) throw ApiError.notFound('That user has not asked to join', 'NO_JOIN_REQUEST');
    if (member.status === 'banned') {
      throw ApiError.forbidden('Unban this user before approving them', 'GROUP_BANNED');
    }
    upsertMember.run(group.id, user.id, 'active');
    notify({ userId: user.id, actorId: req.user.id, type: 'group_approved' });
    res.json({ status: 'active', groupId: group.id, userId: user.id });
  })
);

/** POST /groups/:id/members/:userId/ban - admin only. */
router.post(
  '/groups/:id/members/:userId/ban',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertAdmin(group, req.user.id);
    const user = targetUser(req.params.userId);
    if (user.id === req.user.id) {
      throw ApiError.badRequest('The admin cannot ban themselves', [
        { path: 'userId', message: 'is the group admin' },
      ]);
    }
    upsertMember.run(group.id, user.id, 'banned');
    res.json({ status: 'banned', groupId: group.id, userId: user.id });
  })
);

/** DELETE /groups/:id/members/:userId/ban - admin only, banned -> active. */
router.delete(
  '/groups/:id/members/:userId/ban',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertAdmin(group, req.user.id);
    const user = targetUser(req.params.userId);
    const member = membership(group.id, user.id);
    if (!member || member.status !== 'banned') {
      throw ApiError.notFound('That user is not banned from this group', 'NOT_BANNED');
    }
    upsertMember.run(group.id, user.id, 'active');
    res.json({ status: 'active', groupId: group.id, userId: user.id });
  })
);

/** GET /groups/:id/posts */
router.get(
  '/groups/:id/posts',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    const viewerId = req.user ? req.user.id : null;
    assertCanView(group, viewerId);

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const blockFilter = viewerId
      ? blocks.postVisibilityFilter(viewerId)
      : { sql: '1 = 1', params: {} };

    const result = postService.listPosts({
      viewerId,
      conditions: ['p.group_id = @groupId', blockFilter.sql, viewerId ? settings.postVisibilityCondition() : '1 = 1'],
      params: { groupId: group.id, ...blockFilter.params, meId: viewerId },
      limit,
      cursor,
    });

    res.json({
      groupId: group.id,
      items: result.rows.map((row) => serialize.post(row)),
      nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
    });
  })
);

/** POST /groups/:id/posts - active members only. */
router.post(
  '/groups/:id/posts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = findGroup(req.params.id);
    assertActiveMember(group, req.user.id);
    const body = assertValid(
      s.object({
        content: s.optional(s.string({ max: 20000, trim: false })),
        mediaUrl: s.optional(s.string({ max: 500 })),
        mediaType: s.optional(s.oneOf(['image', 'video'])),
        kind: s.optional(s.oneOf(['post', 'reel', 'video', 'article'])),
        title: s.optional(s.string({ max: 200, trim: false })),
      }),
      req.body || {}
    );

    const container = { groupId: group.id };
    const audience = audienceFor({ userId: req.user.id, container });
    const postId = createPost({ userId: req.user.id, body, container });
    const row = postService.getPostById(postId, req.user.id);
    res.status(201).json({ post: serialize.post(row, { audience }), audience });
  })
);

module.exports = router;
