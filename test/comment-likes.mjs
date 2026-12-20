#!/usr/bin/env node
'use strict';

/**
 * Proof for likes on a comment: the count, who may like, the idempotency, the
 * notification, and the two predicates (block and visibility) that every read of a
 * comment already goes through.
 *
 *   node test/comment-likes.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    process.stdout.write(`  PASS  ${name}\n`);
  } else {
    failed += 1;
    process.stdout.write(`  FAIL  ${name}${detail !== undefined ? ` -> ${JSON.stringify(detail).slice(0, 300)}` : ''}\n`);
  }
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-clikes-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'clikes.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'clikes-test-secret-0123456789abcdef0123';
  process.env.AUTH_RATE_LIMIT_MAX = '1000';
  process.env.API_RATE_LIMIT_MAX = '20000';

  const app = require('../src/app');
  const server = http.createServer(app);
  const port = await listen(server);
  const BASE = `http://127.0.0.1:${port}`;

  async function call(method, urlPath, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${BASE}${urlPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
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
    return { token: res.data.accessToken, id: res.data.user.id };
  }

  const A = await register('amal');
  const B = await register('basel');
  const C = await register('carmen');

  const post = await call('POST', '/posts', { token: A.token, body: { content: 'قهوة الصبح أحسن من اللي بعد الضهر' } });
  const postId = post.data.post.id;
  const comment = await call('POST', `/posts/${postId}/comments`, { token: A.token, body: { content: 'وأنا كمان بحس بكده' } });
  const commentId = comment.data.comment.id;
  check('a new comment starts with no likes', comment.data.comment.likeCount === 0 && comment.data.comment.likedByMe === false, comment.data.comment);

  const like = await call('POST', `/comments/${commentId}/like`, { token: B.token });
  check('POST /comments/:id/like returns liked and likeCount', like.status === 200 && like.data.liked === true && like.data.likeCount === 1, like.data);

  const again = await call('POST', `/comments/${commentId}/like`, { token: B.token });
  check('liking twice is idempotent', again.data.likeCount === 1 && again.data.created === false, again.data);

  const second = await call('POST', `/comments/${commentId}/like`, { token: C.token });
  check('a second account raises the count', second.data.likeCount === 2, second.data);

  const list = await call('GET', `/posts/${postId}/comments`, { token: B.token });
  const listed = list.data.items.find((c) => c.id === commentId);
  check('the comment shape carries likeCount', listed && listed.likeCount === 2, listed);
  check('the comment shape carries likedByMe for the viewer', listed && listed.likedByMe === true, listed);

  const other = await call('GET', `/posts/${postId}/comments`, { token: A.token });
  const seenByAuthor = other.data.items.find((c) => c.id === commentId);
  check('likedByMe is per viewer', seenByAuthor && seenByAuthor.likedByMe === false, seenByAuthor);

  const notes = await call('GET', '/notifications', { token: A.token });
  const likeNote = (notes.data.items || []).find((n) => n.type === 'like' && n.commentId === commentId);
  check('the comment author gets a like notification', Boolean(likeNote), notes.data.items && notes.data.items.slice(0, 3));

  const unlike = await call('DELETE', `/comments/${commentId}/like`, { token: B.token });
  check('DELETE /comments/:id/like returns liked and likeCount', unlike.status === 200 && unlike.data.liked === false && unlike.data.likeCount === 1, unlike.data);

  const unlikeAgain = await call('DELETE', `/comments/${commentId}/like`, { token: B.token });
  check('unliking twice is idempotent', unlikeAgain.data.likeCount === 1 && unlikeAgain.data.removed === false, unlikeAgain.data);

  // The predicate: a blocked viewer cannot like a comment, and cannot see it either.
  await call('POST', `/users/${A.id}/block`, { token: B.token });
  const blockedLike = await call('POST', `/comments/${commentId}/like`, { token: B.token });
  check('a blocked viewer gets 404, not a like', blockedLike.status === 404, blockedLike.data);
  const blockedRead = await call('GET', `/posts/${postId}/comments`, { token: B.token });
  check('the same viewer cannot read the comments either', blockedRead.status === 404, blockedRead.data);
  await call('DELETE', `/users/${A.id}/block`, { token: B.token });

  // Privacy in this build is the author's setting, not a per-post flag: a post only
  // friends can read cannot have its comments liked by a stranger.
  await call('PATCH', '/users/me/settings', { token: A.token, body: { postVisibility: 'friends' } });
  const hiddenLike = await call('POST', `/comments/${commentId}/like`, { token: C.token });
  check('a like on a comment of a friends-only post is 404 for a stranger', hiddenLike.status === 404, hiddenLike.data);
  const hiddenRead = await call('GET', `/posts/${postId}/comments`, { token: C.token });
  check('the same stranger cannot read those comments either', hiddenRead.status === 404, hiddenRead.data);
  await call('PATCH', '/users/me/settings', { token: A.token, body: { postVisibility: 'public' } });

  const missing = await call('POST', '/comments/c0000000-0000-4000-8000-000000000000/like', { token: B.token });
  check('a like on a comment that does not exist is 404', missing.status === 404, missing.data);

  server.close();
  process.stdout.write(`\ncomment likes RESULT: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
