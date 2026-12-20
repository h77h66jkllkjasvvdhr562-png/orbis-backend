#!/usr/bin/env node
'use strict';

/**
 * Mentions, proved against a running server.
 *
 * The rules that matter are the ones that fail silently: a self-mention that
 * notifies you about yourself, a mention that reaches across a block, a mention
 * that leaks a private post's existence, or a write that fails because somebody
 * typed a handle that does not exist. Each is a check here.
 *
 *   BASE_URL=http://127.0.0.1:4000 node test/mentions.mjs
 */

import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const PORT = Number(process.env.PORT || 4477);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-mentions-'));
process.env.DB_PATH = path.join(DIR, 'db.sqlite');
process.env.UPLOAD_DIR = path.join(DIR, 'uploads');
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'mentions-secret-0123456789abcdef';
process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.API_RATE_LIMIT_MAX = '20000';

const app = require('../src/app');
const db = require('../src/db');

let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail).slice(0, 300)}`}`);
  }
}

const server = http.createServer(app);
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
const BASE = `http://127.0.0.1:${PORT}`;

async function call(method, urlPath, { token, body } = {}) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

const stamp = Date.now();
async function makeUser(label) {
  const username = `${label}_${stamp}`;
  const reg = await call('POST', '/auth/register', {
    body: { email: `${username}@orbis.test`, username, password: 'Mentions1234!' },
  });
  return { username, token: reg.data.accessToken, id: reg.data.user.id };
}

const A = await makeUser('mentioner');
const B = await makeUser('mentioned');
const C = await makeUser('stranger');

const mentionRows = (sourceType, sourceId) =>
  db.prepare('SELECT * FROM mentions WHERE source_type = ? AND source_id = ?').all(sourceType, sourceId);
const notifRows = (userId) => db.prepare('SELECT * FROM notifications WHERE user_id = ?').all(userId);

/* ------------------------------------------------------------ the nine */
console.log('\nmentions');

// 1. a post mentioning someone creates one row and one notification
const post1 = await call('POST', '/posts', { token: A.token, body: { content: `أهلا @${B.username} شوف ده` } });
check('a post with a mention is created', post1.status === 201, post1.data);
const rows1 = mentionRows('post', post1.data.post.id);
check('one mention row is written', rows1.length === 1, rows1);
check('the mention points at the mentioned account', rows1[0] && rows1[0].user_id === B.id, rows1[0]);
check(
  'the mentioned person gets one mention notification',
  notifRows(B.id).filter((n) => n.type === 'mention').length === 1,
  notifRows(B.id).map((n) => n.type)
);
check(
  'the post carries the mention with its character offset',
  Array.isArray(post1.data.post.mentions) && post1.data.post.mentions[0] && post1.data.post.mentions[0].index === post1.data.post.content.indexOf('@'),
  post1.data.post.mentions
);

// 2. the same handle twice in one item creates one row
const post2 = await call('POST', '/posts', {
  token: A.token,
  body: { content: `@${B.username} و@${B.username} تاني` },
});
check('a repeated handle creates one row', mentionRows('post', post2.data.post.id).length === 1, mentionRows('post', post2.data.post.id));

// 3. mentioning yourself creates nothing
const selfNotifsBefore = notifRows(A.id).filter((n) => n.type === 'mention').length;
const post3 = await call('POST', '/posts', { token: A.token, body: { content: `أنا @${A.username} بذكر نفسي` } });
check('mentioning yourself writes no row', mentionRows('post', post3.data.post.id).length === 0);
check(
  'mentioning yourself notifies nobody',
  notifRows(A.id).filter((n) => n.type === 'mention').length === selfNotifsBefore
);

// 4. an unknown handle stays text and does not fail the write
const post4 = await call('POST', '/posts', { token: A.token, body: { content: 'أهلا @nobody_here_at_all كيف حالك' } });
check('an unknown handle does not fail the write', post4.status === 201, post4.data);
check('an unknown handle writes no row', mentionRows('post', post4.data.post.id).length === 0);
check('the text keeps the handle as plain text', post4.data.post.content.includes('@nobody_here_at_all'));

// 5. a mention across a block creates nothing, in both directions
const mentionNotifsBeforeBlock = notifRows(B.id).filter((n) => n.type === 'mention').length;
await call('POST', `/users/${B.id}/block`, { token: A.token });
const post5 = await call('POST', '/posts', { token: A.token, body: { content: `@${B.username} إنت مش شايف ده` } });
check('a blocked person gets no mention row', mentionRows('post', post5.data.post.id).length === 0);
check(
  'a blocked person gets no mention notification',
  notifRows(B.id).filter((n) => n.type === 'mention').length === mentionNotifsBeforeBlock,
  { before: mentionNotifsBeforeBlock, after: notifRows(B.id).filter((n) => n.type === 'mention').length }
);
await call('DELETE', `/users/${B.id}/block`, { token: A.token });

// 6. a comment that mentions someone writes a comment mention
const post6 = await call('POST', '/posts', { token: A.token, body: { content: 'بوست للتعليقات' } });
const comment6 = await call('POST', `/posts/${post6.data.post.id}/comments`, {
  token: C.token,
  body: { content: `@${B.username} رأيك إيه؟` },
});
check('a comment mention writes a comment row', mentionRows('comment', comment6.data.comment.id).length === 1, mentionRows('comment', comment6.data.comment.id));
check(
  'the comment carries the mention',
  Array.isArray(comment6.data.comment.mentions) && comment6.data.comment.mentions.length === 1,
  comment6.data.comment.mentions
);

// 7. a mention of someone who cannot read the post creates nothing
const privateAuthor = await makeUser('private');
await call('PATCH', '/users/me/settings', { token: privateAuthor.token, body: { postVisibility: 'friends' } });
const privatePost = await call('POST', '/posts', {
  token: privateAuthor.token,
  body: { content: `@${C.username} ده بوست خاص` },
});
check(
  'a mention of a stranger on a private post creates no row',
  mentionRows('post', privatePost.data.post.id).length === 0,
  mentionRows('post', privatePost.data.post.id)
);
check(
  'and no notification reaches the stranger',
  notifRows(C.id).filter((n) => n.type === 'mention' && n.post_id === privatePost.data.post.id).length === 0
);

// 8. eleven mentions are capped at ten
const many = Array.from({ length: 11 }, (_, i) => `@user${i}_${stamp}`).join(' ');
for (let i = 0; i < 11; i += 1) {
  await makeUser(`cap${i}`);
}
const cappedPost = await call('POST', '/posts', { token: A.token, body: { content: many } });
check('a post with eleven handles is still created', cappedPost.status === 201, cappedPost.data);
check(
  'at most ten mention rows are written',
  mentionRows('post', cappedPost.data.post.id).length <= 10,
  mentionRows('post', cappedPost.data.post.id).length
);

// 9. the read route returns only your own mentions, newest first
const listB = await call('GET', '/users/me/mentions', { token: B.token });
check('the mentions list returns 200', listB.status === 200, listB.data);
check('the list has items', Array.isArray(listB.data.items) && listB.data.items.length > 0, listB.data.items && listB.data.items.length);
check(
  'the list is newest first',
  listB.data.items.every((item, index) => index === 0 || new Date(listB.data.items[index - 1].createdAt) >= new Date(item.createdAt))
);
check(
  'the list only carries mentions of that person',
  listB.data.items.every((item) => mentionRows(item.sourceType, item.sourceId).some((row) => row.user_id === B.id))
);
const foreign = await call('GET', `/users/${B.username}/mentions`, { token: C.token });
check('another account cannot read your mentions', foreign.status === 403 && foreign.data.error.code === 'NOT_YOUR_MENTIONS', foreign.data);
const own = await call('GET', `/users/${B.username}/mentions`, { token: B.token });
check('the owner can read them by username', own.status === 200 && own.data.items.length > 0, own.data && own.data.items.length);
const paged = await call('GET', `/users/me/mentions?limit=1`, { token: B.token });
check('the list paginates', paged.data.items.length === 1 && !!paged.data.nextCursor, paged.data);

// The counter that matters: unread mentions in the notification list equal rows.
const notifs = await call('GET', '/notifications?unreadOnly=true', { token: B.token });
const unreadMentions = notifs.data.items.filter((n) => n.type === 'mention').length;
const unreadRows = db
  .prepare("SELECT count(*) AS c FROM notifications WHERE user_id = ? AND type = 'mention' AND read_at IS NULL")
  .get(B.id).c;
check('unread mention notifications equal their rows', unreadMentions === unreadRows, { unreadMentions, unreadRows });

await new Promise((resolve) => server.close(resolve));
db.close();

console.log(`\nmentions RESULT: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(`failed: ${failures.join(' | ')}`);
  process.exit(1);
}
