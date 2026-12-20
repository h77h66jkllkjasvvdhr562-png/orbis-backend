'use strict';

/**
 * Render the clips the generator skipped.
 *
 * The generator renders a missing clip inline, one at a time, at about twelve
 * seconds each; 68 missing clips block a build for a quarter of an hour. This
 * renders them in parallel and skips anything already on disk, so it is safe to
 * run again after an interruption.
 *
 *   node scripts/content/render-clips.js [--workers=6]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const config = require('../../src/config');
const mediaDir = path.resolve(process.argv.find((v) => v.startsWith('--media-dir='))?.split('=')[1] || config.uploadDir);
const workers = Number(process.argv.find((v) => v.startsWith('--workers='))?.split('=')[1] || 6);
const total = Number(process.argv.find((v) => v.startsWith('--clips='))?.split('=')[1] || 147);
const first = Number(process.argv.find((v) => v.startsWith('--first='))?.split('=')[1] || 0);

const Database = require('better-sqlite3');
const db = new Database(config.dbPath, { readonly: true });
const posts = db.prepare('SELECT id, content FROM posts ORDER BY rowid LIMIT ? OFFSET ?').all(total, first);

const missing = [];
for (const [index, post] of posts.entries()) {
  const filename = `reel-${String(index).padStart(3, '0')}.mp4`;
  if (!fs.existsSync(path.join(mediaDir, filename))) missing.push({ index, filename, caption: post.content });
}
console.log(`clips: ${posts.length} targets, ${missing.length} missing, ${workers} workers`);
if (!missing.length) process.exit(0);

const worker = path.join(__dirname, 'render-one-clip.js');
let next = 0;
let done = 0;
const run = () => {
  if (next >= missing.length) return Promise.resolve();
  const job = missing[next];
  next += 1;
  return new Promise((resolve) => {
    try {
      execFileSync(process.execPath, [worker, mediaDir, job.filename, job.caption, String(job.index)], { stdio: 'pipe' });
      done += 1;
      console.log(`  rendered ${job.filename} (${done}/${missing.length})`);
    } catch (error) {
      console.error(`  failed ${job.filename}: ${String(error.message).slice(0, 200)}`);
    }
    resolve(run());
  });
};
Promise.all(Array.from({ length: workers }, run)).then(() => {
  console.log(`clips: ${done} rendered`);
});
