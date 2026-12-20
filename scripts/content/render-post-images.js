'use strict';

/**
 * Render the post images in parallel and skip any that are already current.
 *
 * The renderer draws a scene (a table, a street, a room, a queue) with no text at
 * all; the caption is the post and belongs under the picture, not inside it. One
 * image takes about three seconds because of the grain pass, so 250 of them one at
 * a time is a quarter of an hour.
 *
 *   node scripts/content/render-post-images.js [--workers=6] [--limit=N]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const config = require('../../src/config');
const mediaDir = path.resolve(process.argv.find((v) => v.startsWith('--media-dir='))?.split('=')[1] || config.uploadDir);
const workers = Number(process.argv.find((v) => v.startsWith('--workers='))?.split('=')[1] || 6);
const limit = Number(process.argv.find((v) => v.startsWith('--limit='))?.split('=')[1] || 1000);
const since = Number(process.argv.find((v) => v.startsWith('--since='))?.split('=')[1] || 0);

const Database = require('better-sqlite3');
const db = new Database(config.dbPath, { readonly: true });
const posts = db.prepare("SELECT id, media_url, category FROM posts WHERE media_type = 'image'").all();

const jobs = [];
for (const post of posts) {
  const name = String(post.media_url || '').split('/').pop();
  if (!name) continue;
  const target = path.join(mediaDir, name);
  const fresh = since && fs.existsSync(target) && fs.statSync(target).mtimeMs >= since;
  if (fresh) continue;
  jobs.push({ name, seed: name.length * 13 + post.id.charCodeAt(0), topic: String(post.category || '').trim() });
  if (jobs.length >= limit) break;
}
console.log(`post images: ${posts.length} targets, ${jobs.length} to render, ${workers} workers`);
if (!jobs.length) process.exit(0);

const worker = path.join(__dirname, 'render-one-image.js');
let next = 0;
let done = 0;
const run = () => {
  if (next >= jobs.length) return Promise.resolve();
  const job = jobs[next];
  next += 1;
  return new Promise((resolve) => {
    try {
      execFileSync(process.execPath, [worker, mediaDir, job.name, String(job.seed), job.topic], { stdio: 'pipe' });
      done += 1;
      if (done % 10 === 0) console.log(`  rendered ${done}/${jobs.length}`);
    } catch (error) {
      console.error(`  failed ${job.name}: ${String(error.message).slice(0, 160)}`);
    }
    resolve(run());
  });
};
Promise.all(Array.from({ length: workers }, run)).then(() => console.log(`post images: ${done} rendered`));
