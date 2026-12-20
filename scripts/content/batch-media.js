#!/usr/bin/env node
'use strict';

/**
 * Render media in parallel, in slices, so the full content run can be done in
 * batches of a couple of minutes each.
 *
 *   node scripts/content/batch-media.js --kind=clip --from=0 --to=40 --concurrency=4
 *
 * Existing files are skipped, so a batch can be re-run after an interruption and
 * only the missing files are rendered. Every file is written atomically.
 */

const fs = require('fs');
const path = require('path');

const config = require('../../src/config');
const media = require('./media');
const text = require('./text');

function arg(name, fallback) {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const KIND = arg('kind', 'clip');
const FROM = Number(arg('from', 0));
const TO = Number(arg('to', 10));
const CONCURRENCY = Number(arg('concurrency', 4));
const SEED = Number(arg('seed', 1));
const MEDIA_DIR = path.resolve(arg('media-dir', config.uploadDir));
const SECONDS = Number(arg('seconds', 14));

fs.mkdirSync(MEDIA_DIR, { recursive: true });

// The caption burned into a file must be the caption the post row carries, or
// the app shows a post whose text disagrees with its own pixels. That happened
// once: this script drew from the raw text bank while generate.js drew from the
// assigned post content. The database is the source of truth here, so the file
// name is looked up against the post that owns it.
const Database = require('better-sqlite3');
const db = new Database(require('../../src/config').dbPath, { readonly: true });
const owned = new Map();
for (const row of db
  .prepare(
    `SELECT media_url, content, duration_sec FROM posts
      WHERE media_url LIKE '/uploads/post-%' OR media_url LIKE '/uploads/reel-%'`
  )
  .all()) {
  owned.set(path.basename(row.media_url), row);
}
if (owned.size === 0) {
  console.error('no post rows carry media yet: run scripts/content/generate.js first so every file has an owner');
  process.exit(2);
}
const captions = Object.values(text.POSTS).flat();

const jobs = [];
for (let i = FROM; i < TO; i += 1) {
  const filename = KIND === 'clip' ? `reel-${String(i).padStart(3, '0')}.mp4` : `post-${String(i).padStart(4, '0')}.jpg`;
  jobs.push({ index: i, filename, target: path.join(MEDIA_DIR, filename) });
}

let done = 0;
let skipped = 0;
let failed = 0;
let bytes = 0;

function nextJob() {
  return jobs.shift();
}

function worker() {
  const job = nextJob();
  if (!job) return Promise.resolve();
  if (fs.existsSync(job.target)) {
    skipped += 1;
    bytes += media.sizeOf(job.target);
    return worker();
  }
  const owner = owned.get(job.filename);
  const caption = owner ? owner.content : captions[(SEED + job.index) % captions.length];
  try {
    if (KIND === 'clip') {
      // One plate per clip, no text on it, so the only caption in frame is the
      // one the clip draws.
      const plate = `plate-${String(job.index).padStart(3, '0')}.jpg`;
      const platePath = path.join(MEDIA_DIR, plate);
      if (!fs.existsSync(platePath)) {
        media.renderIllustration({ dir: MEDIA_DIR, filename: plate, seed: SEED + job.index });
      }
      media.renderClip({
        dir: MEDIA_DIR,
        filename: job.filename,
        caption,
        illustration: platePath,
        seed: SEED + job.index,
        seconds: owner && owner.duration_sec ? owner.duration_sec : SECONDS,
      });
    } else {
      media.renderPostImage({ dir: MEDIA_DIR, filename: job.filename, caption, seed: SEED + job.index });
    }
    done += 1;
    bytes += media.sizeOf(job.target);
  } catch (err) {
    failed += 1;
    process.stderr.write(`failed ${job.filename}: ${err.message}\n`);
  }
  return worker();
}

Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, worker)).then(() => {
  const mb = (value) => (value / 1048576).toFixed(1);
  console.log(
    `kind=${KIND} range=${FROM}-${TO} rendered=${done} skipped=${skipped} failed=${failed} bytes=${mb(bytes)}MB`
  );
  process.exit(failed > 0 ? 1 : 0);
});
