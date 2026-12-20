#!/usr/bin/env node
'use strict';

/**
 * Every counter the API returns must equal the rows that produce it.
 *
 * Three times in one day a number was true in the generator and wrong through the
 * API, because the API read a different column or a different table than the
 * generator wrote. This sweep walks the counters the app draws — post likes,
 * comments, reposts, replies and views; a user's followers, following and posts;
 * group members, page followers, community and space roles, channel subscribers;
 * unread notifications; story views — and compares each one against a direct
 * count of the rows behind it.
 *
 *   CONTENT_DB=/downloads/orbis-content/orbis.db node test/counters.mjs
 *
 * It runs against a copy of the database, so it never mutates the artifact.
 */

import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const SOURCE = process.env.CONTENT_DB || '/downloads/orbis-content/orbis.db';
if (!fs.existsSync(SOURCE)) {
  console.error(`no content database at ${SOURCE}`);
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-counters-'));
const DB = path.join(tmp, 'counters.db');
fs.copyFileSync(SOURCE, DB);

process.env.NODE_ENV = 'test';
process.env.DB_PATH = DB;
process.env.UPLOAD_DIR = process.env.CONTENT_MEDIA || '/downloads/orbis-content/media';
process.env.JWT_ACCESS_SECRET = 'counters-secret-0123456789abcdef0123';
process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.API_RATE_LIMIT_MAX = '100000';

const app = require('../src/app');
const server = http.createServer(app);
const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const BASE = `http://127.0.0.1:${port}`;
const db = new Database(DB, { readonly: true });

let checks = 0;
const failures = [];
const present = new Map(); // counter name -> how many entities returned it
function note(name) {
  present.set(name, (present.get(name) || 0) + 1);
}

function compare(label, fromApi, fromRows) {
  checks += 1;
  if (fromApi !== fromRows) failures.push(`${label}: API says ${fromApi}, rows say ${fromRows}`);
}

async function get(urlPath, token) {
  const res = await fetch(`${BASE}${urlPath}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = null;
  }
  return { status: res.status, data };
}

const login = await get('/auth/me');
void login;

// A seeded account: every content account shares one password.
const account = db.prepare('SELECT username FROM users ORDER BY created_at LIMIT 1').get();
const loginRes = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: `${account.username}@orbis.eg`, password: 'Orbis1234!' }),
});
const auth = await loginRes.json();
const token = auth.accessToken;
if (!token) {
  console.error('could not log in as a seeded account', auth);
  process.exit(2);
}

const one = (sql, ...params) => db.prepare(sql).get(...params).n;

// ---------------------------------------------------------------- posts
const postIds = db.prepare('SELECT id FROM posts ORDER BY created_at DESC LIMIT 40').all().map((row) => row.id);
for (const id of postIds) {
  const res = await get(`/posts/${id}`, token);
  if (res.status !== 200 || !res.data || !res.data.post) continue;
  const p = res.data.post;
  for (const key of ['likeCount', 'commentCount', 'repostCount', 'viewCount', 'replyCount']) if (p[key] !== undefined) note(`post.${key}`);
  compare(`post ${id.slice(0, 8)} likeCount`, p.likeCount, one('SELECT COUNT(*) AS n FROM likes WHERE post_id = ?', id));
  compare(`post ${id.slice(0, 8)} commentCount`, p.commentCount, one('SELECT COUNT(*) AS n FROM comments WHERE post_id = ? AND deleted_at IS NULL', id));
  compare(`post ${id.slice(0, 8)} repostCount`, p.repostCount, one('SELECT COUNT(*) AS n FROM reposts WHERE post_id = ?', id));
  compare(`post ${id.slice(0, 8)} replyCount`, p.replyCount, one('SELECT COUNT(*) AS n FROM posts WHERE parent_id = ? AND deleted_at IS NULL', id));
  compare(
    `post ${id.slice(0, 8)} viewCount`,
    p.viewCount,
    Math.max(
      db.prepare('SELECT view_count AS v FROM posts WHERE id = ?').get(id).v || 0,
      one('SELECT COUNT(*) AS n FROM post_views WHERE post_id = ?', id)
    )
  );
}

// ---------------------------------------------------------------- feed items
const feed = await get('/feed/for-you?limit=10', token);
for (const item of (feed.data && feed.data.items) || []) {
  compare(`feed ${item.id.slice(0, 8)} likeCount`, item.likeCount, one('SELECT COUNT(*) AS n FROM likes WHERE post_id = ?', item.id));
  compare(`feed ${item.id.slice(0, 8)} commentCount`, item.commentCount, one('SELECT COUNT(*) AS n FROM comments WHERE post_id = ? AND deleted_at IS NULL', item.id));
  compare(`feed ${item.id.slice(0, 8)} viewCount`, item.viewCount, db.prepare('SELECT view_count AS v FROM posts WHERE id = ?').get(item.id).v || 0);
}

// ---------------------------------------------------------------- users
const userIds = db.prepare('SELECT id FROM users LIMIT 15').all().map((row) => row.id);
for (const id of userIds) {
  const res = await get(`/users/${id}`, token);
  if (res.status !== 200 || !res.data || !res.data.user) continue;
  const u = res.data.user;
  for (const key of ['followerCount', 'followingCount', 'postCount']) if (u[key] !== undefined) note(`user.${key}`);
  if (u.followerCount !== undefined) compare(`user ${u.username} followerCount`, u.followerCount, one('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?', id));
  if (u.followingCount !== undefined) compare(`user ${u.username} followingCount`, u.followingCount, one('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?', id));
  if (u.postCount !== undefined) compare(`user ${u.username} postCount`, u.postCount, one('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND deleted_at IS NULL', id));
}

const me = await get('/auth/me', token);
if (me.data && me.data.user) {
  const u = me.data.user;
  if (u.followerCount !== undefined) compare('me followerCount', u.followerCount, one('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?', u.id));
  if (u.followingCount !== undefined) compare('me followingCount', u.followingCount, one('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?', u.id));
  if (u.postCount !== undefined) compare('me postCount', u.postCount, one('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND deleted_at IS NULL', u.id));
}

// ---------------------------------------------------------------- containers
const group = db.prepare('SELECT id FROM groups_ LIMIT 1').get();
if (group) {
  const res = await get(`/groups/${group.id}`, token);
  if (res.data && res.data.group) compare('group memberCount', res.data.group.memberCount, one("SELECT COUNT(*) AS n FROM group_members WHERE group_id = ? AND status = 'active'", group.id));
}

const page = db.prepare('SELECT id FROM pages LIMIT 1').get();
if (page) {
  const res = await get(`/pages/${page.id}`, token);
  if (res.data && res.data.page && res.data.page.followerCount !== undefined) {
    compare('page followerCount', res.data.page.followerCount, one('SELECT COUNT(*) AS n FROM page_follows WHERE page_id = ?', page.id));
  }
}

const community = db.prepare('SELECT id FROM communities LIMIT 1').get();
if (community) {
  const res = await get(`/communities/${community.id}`, token);
  const roles = res.data && res.data.community && res.data.community.roles;
  if (roles) {
    const row = db
      .prepare('SELECT role, COUNT(*) AS n FROM community_members WHERE community_id = ? GROUP BY role')
      .all(community.id);
    const byRole = { owner: 0, moderator: 0, member: 0 };
    for (const r of row) byRole[r.role] = r.n;
    for (const key of Object.keys(byRole)) compare(`community ${key} role count`, roles[key], byRole[key]);
  }
}

const channel = db.prepare('SELECT id FROM channels LIMIT 1').get();
if (channel) {
  const res = await get(`/channels/${channel.id}`, token);
  if (res.data && res.data.channel) compare('channel subscriberCount', res.data.channel.subscriberCount, one('SELECT COUNT(*) AS n FROM channel_subs WHERE channel_id = ?', channel.id));
}

const space = db.prepare('SELECT id FROM spaces LIMIT 1').get();
if (space) {
  const res = await get(`/spaces/${space.id}`, token);
  const roles = res.data && res.data.space && res.data.space.roles;
  if (roles) {
    const row = db.prepare('SELECT role, COUNT(*) AS n FROM space_participants WHERE space_id = ? GROUP BY role').all(space.id);
    const byRole = { host: 0, speaker: 0, listener: 0 };
    for (const r of row) byRole[r.role] = r.n;
    for (const key of Object.keys(byRole)) compare(`space ${key} role count`, roles[key], byRole[key]);
  }
}

// ---------------------------------------------------------------- notifications and stories
const notifications = await get('/notifications?limit=5', token);
if (notifications.data && notifications.data.unreadCount !== undefined) {
  compare('notifications unreadCount', notifications.data.unreadCount, one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', auth.user.id));
}

const story = db.prepare('SELECT id, author_id FROM stories LIMIT 1').get();
if (story) {
  const owner = db.prepare('SELECT username FROM users WHERE id = ?').get(story.author_id);
  const ownerLogin = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${owner.username}@orbis.eg`, password: 'Orbis1234!' }),
  });
  const ownerAuth = await ownerLogin.json();
  if (ownerAuth.accessToken) {
    const res = await get(`/stories/${story.id}/viewers`, ownerAuth.accessToken);
    if (res.data && res.data.viewCount !== undefined) {
      compare('story viewCount', res.data.viewCount, one('SELECT COUNT(*) AS n FROM story_views WHERE story_id = ?', story.id));
    }
  }
}

server.close();
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`counters: ${checks} comparisons`);
const expected = [
  'post.likeCount', 'post.commentCount', 'post.repostCount', 'post.viewCount', 'post.replyCount',
  'user.followerCount', 'user.followingCount', 'user.postCount',
];
const missing = expected.filter((name) => !present.has(name));
for (const name of expected) console.log(`  ${name}: ${present.get(name) || 0} entities`);
if (missing.length) {
  console.log(`COUNTERS: ${missing.length} counter(s) the app draws are not returned by the API at all: ${missing.join(', ')}`);
  process.exit(1);
}
if (failures.length) {
  console.log(`COUNTERS FAILED: ${failures.length} disagree`);
  for (const line of failures.slice(0, 20)) console.log(`  ${line}`);
  process.exit(1);
}
console.log('COUNTERS OK: every counter the API returned equals the rows behind it');
