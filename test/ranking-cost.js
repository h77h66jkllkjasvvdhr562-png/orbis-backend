#!/usr/bin/env node
'use strict';

/**
 * Proves the ranking cost is constant.
 *
 * The Flask prototype scored a 300-row candidate window with four COUNT queries
 * per post (plus four more per rendered post). This script counts the actual
 * SQLite statements one `forYouFeed` call issues, for a small and a large set of
 * posts, and fails if the count grows with the number of posts.
 *
 *   node test/ranking-cost.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-ranking-'));
process.env.DB_PATH = path.join(dir, 'ranking.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');

const db = require('../src/db');

// Count every statement the service prepares.
let prepared = 0;
const originalPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  prepared += 1;
  return originalPrepare(sql);
};

const ranking = require('../src/services/ranking');

function seed({ authors, postsPerAuthor }) {
  const now = Date.now();
  const userIds = [];
  for (let a = 0; a < authors; a += 1) {
    const id = `user-${a}`;
    userIds.push(id);
    db.prepare(
      `INSERT INTO users (id, username, email, password_hash, display_name, bio, created_at, updated_at)
       VALUES (?, ?, ?, 'x', ?, '', ?, ?)`
    ).run(id, `author${a}`, `author${a}@example.test`, `Author ${a}`, new Date(now).toISOString(), new Date(now).toISOString());
  }

  let created = 0;
  for (let a = 0; a < authors; a += 1) {
    for (let p = 0; p < postsPerAuthor; p += 1) {
      const id = `post-${a}-${p}`;
      const createdAt = new Date(now - created * 60000).toISOString();
      db.prepare(
        `INSERT INTO posts (id, user_id, content, kind, like_count, comment_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(id, userIds[a], `post ${a}-${p}`, p % 3 === 0 ? 'reel' : 'post', p, createdAt, createdAt);
      created += 1;
    }
  }
  return { viewerId: userIds[0], total: created };
}

function measure(viewerId) {
  prepared = 0;
  const started = process.hrtime.bigint();
  const result = ranking.forYouFeed({ viewerId, limit: 20 });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return { statements: prepared, ms, ranked: result.total, items: result.scored.length };
}

function run(label, authors, postsPerAuthor) {
  db.exec('DELETE FROM posts; DELETE FROM users; DELETE FROM likes; DELETE FROM reposts; DELETE FROM post_views;');
  const seeded = seed({ authors, postsPerAuthor });
  const result = measure(seeded.viewerId);
  console.log(
    `${label}: ${seeded.total} posts -> ${result.statements} statements, ${result.items} items ranked from ${result.ranked} candidates, ${result.ms.toFixed(1)} ms`
  );
  return result;
}

const small = run('small ', 5, 1); // 5 posts
const large = run('large ', 12, 20); // 240 posts

let failed = 0;
if (small.statements !== large.statements) {
  console.error(`FAIL: statement count grew with the number of posts (${small.statements} -> ${large.statements})`);
  failed += 1;
} else {
  console.log(`PASS: statement count is constant at ${small.statements} regardless of post count`);
}

if (large.statements > 10) {
  console.error(`FAIL: ${large.statements} statements per feed load is more than expected (candidates + relationships)`);
  failed += 1;
} else {
  console.log('PASS: a feed load costs a handful of statements, not one per post');
}

if (large.ranked < 100) {
  console.error(`FAIL: only ${large.ranked} candidates were ranked; the window should cover the seeded set`);
  failed += 1;
} else {
  console.log(`PASS: ${large.ranked} candidates ranked in one pass`);
}

db.close();
fs.rmSync(dir, { recursive: true, force: true });

console.log(failed === 0 ? 'RESULT: ranking cost OK' : `RESULT: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
