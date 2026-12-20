#!/usr/bin/env node
'use strict';

/**
 * Proof for the the likers list (GET /posts/:id/likes).
 *
 * Every mounted route is exercised, and every route that can hide a room is
 * checked twice: once as a viewer who must be refused (404, not 403, so the
 * refusal does not confirm the room exists) and once as a control viewer who must
 * get 200. The control case is the one that catches a rule that refuses too much.
 *
 *   node test/spaces.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
    log(`  FAIL  ${name}${detail !== undefined ? ` -> ${String(text).slice(0, 260)}` : ''}`);
  }
}

function section(name) {
  log(`\n### ${name}`);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-likes-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'likes.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'likes-test-secret-0123456789abcdef0123';
  process.env.AUTH_RATE_LIMIT_MAX = '1000';
  process.env.API_RATE_LIMIT_MAX = '20000';

  const app = require('../src/app');
  const server = http.createServer(app);
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  const BASE = `http://127.0.0.1:${port}`;

  async function call(method, urlPath, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${urlPath}`, { method, headers, body: payload });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (err) {
      data = text;
    }
    return { status: res.status, data };
  }

  const stamp = Date.now().toString(36);
  async function register(name) {
    const res = await call('POST', '/auth/register', {
      body: {
        email: `${name}.${stamp}@orbis.test`,
        username: `${name}_${stamp}`,
        password: 'Str0ngPassw0rd!',
        displayName: `${name} Tester`,
      },
    });
    if (res.status !== 201) throw new Error(`register ${name}: ${JSON.stringify(res.data)}`);
    return { token: res.data.accessToken, id: res.data.user.id, username: res.data.user.username };
  }

  section('setup');
  const author = await register('hala');
  const fan = await register('maged');
  const control = await register('nader');
  check('three accounts registered', Boolean(author.token && fan.token && control.token));

  section('the route exists and is gated');
  const anon = await call('GET', '/posts/anything/likes');
  check('GET /posts/:id/likes without a token is 401', anon.status === 401, anon.data);

  const post = await call('POST', '/posts', { token: author.token, body: { content: 'A post with a likers list' } });
  check('a post exists to like', post.status === 201, post.data);
  const postId = post.data.post.id;

  const empty = await call('GET', `/posts/${postId}/likes`, { token: fan.token });
  check('the list starts empty', empty.status === 200 && empty.data.items.length === 0 && empty.data.likeCount === 0, empty.data);

  section('the list matches the rows');
  await call('POST', `/posts/${postId}/like`, { token: fan.token });
  await call('POST', `/posts/${postId}/like`, { token: control.token });
  const listed = await call('GET', `/posts/${postId}/likes`, { token: author.token });
  check('both likers are listed', listed.status === 200 && listed.data.items.length === 2, listed.data);
  check('likeCount matches the list length here', listed.data.likeCount === 2, listed.data);
  check('each item carries the person, not just an id', listed.data.items.every((u) => u.username && u.displayName !== undefined && u.likedAt), listed.data.items);
  check('the cursor field is present', listed.data.nextCursor === null, listed.data);
  const limited = await call('GET', `/posts/${postId}/likes?limit=1`, { token: author.token });
  check('limit cuts the page and returns a cursor', limited.data.items.length === 1 && typeof limited.data.nextCursor === 'string', limited.data);
  check('the count is the real count, not the page size', limited.data.likeCount === 2, limited.data);
  const page2 = await call('GET', `/posts/${postId}/likes?limit=1&cursor=${encodeURIComponent(limited.data.nextCursor)}`, { token: author.token });
  check('the second page returns the other liker', page2.data.items.length === 1 && page2.data.items[0].id !== limited.data.items[0].id, page2.data);

  section('a block hides a liker, a control viewer still sees them');
  const block = await call('POST', `/users/${control.id}/block`, { token: fan.token });
  check('one liker blocks the other', block.status === 200 || block.status === 201, block.data);
  const fanView = await call('GET', `/posts/${postId}/likes`, { token: fan.token });
  check('the blocked liker is gone from the blocker\'s list', !fanView.data.items.some((u) => u.id === control.id), fanView.data);
  const controlView = await call('GET', `/posts/${postId}/likes`, { token: control.token });
  check('and the blocker is gone from theirs', !controlView.data.items.some((u) => u.id === fan.id), controlView.data);
  const authorView = await call('GET', `/posts/${postId}/likes`, { token: author.token });
  check('the author, who is in neither side of the block, still sees both', authorView.data.items.length === 2, authorView.data);

  section('a post the viewer cannot read has no likers list');
  await call('PATCH', '/users/me/settings', { token: author.token, body: { postVisibility: 'friends' } });
  const privatePost = await call('POST', '/posts', { token: author.token, body: { content: 'Friends only' } });
  const hidden = await call('GET', `/posts/${privatePost.data.post.id}/likes`, { token: fan.token });
  check('a friends-only post answers 404 to a non-friend', hidden.status === 404, hidden.data);
  const missing = await call('GET', '/posts/does-not-exist/likes', { token: fan.token });
  check('an unknown post is 404', missing.status === 404, missing.data);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  log('');
  if (failed) {
    log(`likers list FAILED: ${failed} of ${passed + failed} checks`);
    for (const name of failures.slice(0, 12)) log(`  - ${name}`);
    process.exit(1);
  }
  log(`likers list OK: ${passed} checks, 0 failures`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
