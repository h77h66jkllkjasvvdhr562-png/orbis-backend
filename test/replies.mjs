#!/usr/bin/env node
'use strict';

/**
 * Proof for the reply link: a comment that answers another comment carries the
 * comment it answers, so a reader can see who is being addressed instead of a
 * name floating with nothing behind it.
 *
 *   node test/replies.mjs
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-replies-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'replies.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'replies-test-secret-0123456789abcdef0123';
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

  const post = await call('POST', '/posts', { token: A.token, body: { content: 'قهوة الصبح أحسن من القهوة اللي بعد الضهر' } });
  const other = await call('POST', '/posts', { token: A.token, body: { content: 'المواصلات النهاردة كانت أسرع من العادي' } });
  const postId = post.data.post.id;
  const otherId = other.data.post.id;

  const first = await call('POST', `/posts/${postId}/comments`, { token: A.token, body: { content: 'وأنا كمان بحس بكده' } });
  check('a top-level comment is created', first.status === 201, first.data);
  const firstId = first.data.comment.id;
  check('a top-level comment has no parent', first.data.comment.parentCommentId === null, first.data.comment);

  const reply = await call('POST', `/posts/${postId}/comments`, {
    token: B.token,
    body: { content: 'يا أمل أنا معاك في النقطة دي', parentCommentId: firstId },
  });
  check('a reply is created', reply.status === 201, reply.data);
  check('the reply carries the comment it answers', reply.data.comment.parentCommentId === firstId, reply.data.comment);
  check('the reply names the author it answers', reply.data.comment.replyToUserId === A.id, reply.data.comment);

  const list = await call('GET', `/posts/${postId}/comments`, { token: B.token });
  const listed = list.data.items.find((c) => c.id === reply.data.comment.id);
  check('GET /posts/:id/comments returns the parent link', listed && listed.parentCommentId === firstId, listed);

  const wrongPost = await call('POST', `/posts/${otherId}/comments`, {
    token: B.token,
    body: { content: 'رد على تعليق في بوست تاني', parentCommentId: firstId },
  });
  check('a reply to a comment on another post is refused', wrongPost.status === 400, wrongPost.data);

  const missing = await call('POST', `/posts/${postId}/comments`, {
    token: B.token,
    body: { content: 'رد على تعليق مش موجود', parentCommentId: 'c0000000-0000-4000-8000-000000000000' },
  });
  check('a reply to a comment that does not exist is 404', missing.status === 404, missing.data);

  const deleted = await call('DELETE', `/comments/${firstId}`, { token: A.token });
  check('the parent can be deleted', deleted.status === 200 || deleted.status === 204, deleted.data);
  const afterDelete = await call('POST', `/posts/${postId}/comments`, {
    token: B.token,
    body: { content: 'رد بعد الحذف', parentCommentId: firstId },
  });
  check('a reply to a deleted comment is refused', afterDelete.status === 404, afterDelete.data);

  server.close();
  process.stdout.write(`\nreplies RESULT: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
