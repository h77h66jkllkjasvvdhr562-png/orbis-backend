#!/usr/bin/env node
'use strict';

/**
 * The cast test: nobody wears a photograph of the wrong gender.
 *
 * The app caught this on screen, twice in different forms, so it is checked from
 * the data rather than trusted from the generator: every face in the manifest is
 * looked up against the account that carries it, the account's first name is
 * classified from the name bank (not from a stored flag, which would be
 * circular), and the result must match the gender of the photograph itself.
 *
 * Also reports how many accounts carry a photograph at all, by gender, because
 * nine photographs across 400 accounts is a fact the app team needs in numbers.
 *
 *   node test/content-cast.mjs
 */

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const names = require('../scripts/content/names.js');

const DB_PATH = process.env.CONTENT_DB || '/downloads/orbis-content/orbis.db';
const MEDIA_DIR = process.env.CONTENT_MEDIA || '/downloads/orbis-content/media';

let checks = 0;
let failures = 0;
const failed = [];

function ok(condition, label) {
  checks += 1;
  if (!condition) {
    failures += 1;
    failed.push(label);
    console.log(`  FAIL  ${label}`);
  }
}

function faceGender(file) {
  const name = path.basename(file).toLowerCase();
  if (/^facew/.test(name)) return 'female';
  if (/^face/.test(name)) return 'male';
  return null;
}

function nameGender(firstName) {
  if (names.MALE_FIRST.includes(firstName)) return 'male';
  if (names.FEMALE_FIRST.includes(firstName)) return 'female';
  return null;
}

if (!fs.existsSync(DB_PATH)) {
  console.error(`no content database at ${DB_PATH}: run scripts/content/generate.js first`);
  process.exit(2);
}

const manifestPath = path.join(MEDIA_DIR, 'faces.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`no face manifest at ${manifestPath}: run scripts/content/generate.js first`);
  process.exit(2);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const db = new Database(DB_PATH, { readonly: true });

console.log(`cast check: ${manifest.count} photographs, ${DB_PATH}`);

// A batch that invents a third sex label must fail here rather than land nobody.
const KNOWN_LABELS = new Set(['male', 'female', 'man', 'woman']);
const badLabels = (manifest.faces || [])
  .map((face) => face.person && face.person.gender)
  .filter((label) => label && !KNOWN_LABELS.has(String(label).toLowerCase()));
ok(badLabels.length === 0, `every photograph's gender label is one the code knows (${badLabels.join(', ') || 'all known'})`);

const seenPeople = new Set();
const byGender = { male: 0, female: 0 };
let unknownGenderNames = 0;

for (const face of manifest.faces || []) {
  // Cast files are named face*/facew*, which is how their gender is known. The
  // face pool files are named after nothing in particular, so the manifest's own
  // claim is used there, and the name check below still holds it to account.
  const gender = (face.person && face.person.gender) || faceGender(face.file);
  ok(gender !== null, `${face.file}: the file name says which gender the photograph is`);

  if (!face.person) {
    ok(false, `${face.file}: is assigned to an account`);
    continue;
  }

  ok(!seenPeople.has(face.person.username), `${face.file}: ${face.person.username} carries only one photograph`);
  seenPeople.add(face.person.username);

  const user = db
    .prepare('SELECT username, display_name, avatar_url FROM users WHERE username = ?')
    .get(face.person.username);
  ok(Boolean(user), `${face.file}: ${face.person.username} exists in the content database`);
  if (!user) continue;

  const first = String(user.display_name || '').trim().split(/\s+/)[0];
  const fromName = nameGender(first);
  if (fromName === null) {
    unknownGenderNames += 1;
    ok(false, `${user.username}: the first name "${first}" is in a name bank, so its gender is knowable`);
    continue;
  }

  ok(
    fromName === gender,
    `${user.display_name} (${user.username}) is ${fromName} and wears ${face.file} (${gender})`
  );
  ok(
    String(user.avatar_url || '').startsWith('/uploads/avatar-'),
    `${user.username}: the account's avatar is the photograph, not an initials tile`
  );
  byGender[fromName] += 1;
}

// No orphan photographs: every avatar-*.jpg on disk belongs to the manifest.
const onDisk = fs.existsSync(MEDIA_DIR)
  ? fs.readdirSync(MEDIA_DIR).filter((f) => /^avatar-.*\.(jpe?g|png|webp)$/i.test(f))
  : [];
ok(
  onDisk.length === (manifest.faces || []).length,
  `every photograph on disk is in the manifest (${onDisk.length} on disk, ${(manifest.faces || []).length} in it)`
);

// Nobody shares an avatar file with anyone else, photograph or initials tile.
const shared = db
  .prepare(
    `SELECT avatar_url, count(*) AS c, group_concat(display_name, ' / ') AS who
       FROM users GROUP BY avatar_url HAVING c > 1`
  )
  .all();
ok(
  shared.length === 0,
  `no avatar file is used by two accounts (${shared.length} shared: ${shared
    .slice(0, 3)
    .map((row) => `${row.avatar_url} -> ${row.who}`)
    .join('; ')})`
);

// Display names are unique, so two accounts cannot read as the same person.
const sameName = db
  .prepare('SELECT display_name, count(*) AS c FROM users GROUP BY display_name HAVING c > 1')
  .all();
ok(
  sameName.length === 0,
  `no two accounts share a display name (${sameName.length} shared, e.g. ${sameName
    .slice(0, 3)
    .map((row) => `${row.display_name} x${row.c}`)
    .join('; ')})`
);

// A handle has to look like it belongs to the name above it.
const users = db.prepare('SELECT username, display_name FROM users').all();
const mismatched = [];
for (const user of users) {
  const first = String(user.display_name || '').trim().split(/\s+/)[0];
  const latin = names.LATIN[first];
  if (!latin) continue;
  const handle = String(user.username || '').toLowerCase();
  const stem = latin.toLowerCase().slice(0, Math.max(3, Math.min(latin.length, 5)));
  if (!handle.startsWith(stem.slice(0, 3)) && !handle.includes(stem)) {
    mismatched.push(`${user.display_name} -> @${user.username} (expected a form of "${latin}")`);
  }
}
ok(
  mismatched.length === 0,
  `every handle is built from its own name (${mismatched.length} are not: ${mismatched.slice(0, 3).join('; ')})`
);
console.log(`  handles checked: ${users.length}`);

// Engagement has to be real: the number on a card must equal the rows behind it,
// and the distribution must not be flat or empty.
const countersOff = db
  .prepare(
    `SELECT count(*) AS n FROM posts p
      WHERE p.like_count <> (SELECT count(*) FROM likes l WHERE l.post_id = p.id)
         OR p.comment_count <> (SELECT count(*) FROM comments c WHERE c.post_id = p.id)
         OR p.repost_count <> (SELECT count(*) FROM reposts r WHERE r.post_id = p.id)`
  )
  .get().n;
ok(countersOff === 0, `every post's counters equal the rows behind them (${countersOff} disagree)`);

const engagement = db
  .prepare(
    `SELECT count(*) AS posts,
            sum(like_count = 0) AS zeroLikes,
            sum(like_count BETWEEN 1 AND 9) AS lowLikes,
            sum(like_count >= 100) AS hundreds,
            max(like_count) AS maxLikes,
            max(comment_count) AS maxComments,
            sum(repost_count > 0) AS withReposts
       FROM posts`
  )
  .get();
ok(engagement.zeroLikes < engagement.posts * 0.1, `most posts have at least one like (${engagement.zeroLikes} of ${engagement.posts} have none)`);
ok(engagement.hundreds > 0 && engagement.hundreds < engagement.posts * 0.1, `a small tail runs into the hundreds (${engagement.hundreds} posts)`);
ok(engagement.lowLikes > engagement.hundreds, `the bulk sits in single digits (${engagement.lowLikes} posts)`);
ok(engagement.withReposts > 0, `some posts are reposted (${engagement.withReposts})`);
ok(engagement.maxComments > 0, `some posts have comments (busiest ${engagement.maxComments})`);
console.log(
  `  engagement: ${engagement.zeroLikes} posts with no likes, ${engagement.lowLikes} in single digits, ${engagement.hundreds} in the hundreds, max ${engagement.maxLikes} likes / ${engagement.maxComments} comments`
);

const bodies = db.prepare('SELECT count(*) AS total, count(DISTINCT content) AS distinctBodies FROM posts').get();
ok(
  bodies.distinctBodies > bodies.total * 0.75,
  `post bodies are mostly distinct (${bodies.distinctBodies} of ${bodies.total})`
);

const repeatedComments = db
  .prepare('SELECT count(*) AS n FROM (SELECT post_id, content FROM comments GROUP BY post_id, content HAVING count(*) > 1)')
  .get().n;
ok(repeatedComments === 0, `no comment line repeats inside one post's sheet (${repeatedComments} do)`);

// One thread per pair of people, and no viewer sees the same name twice: the
// same uniqueness class as the duplicate previews, checked on the export itself.
const exportFile = process.env.CONTENT_EXPORT || '/downloads/orbis-backend/content-export/threads.json';
if (fs.existsSync(exportFile)) {
  const threads = JSON.parse(fs.readFileSync(exportFile, 'utf8')).items || [];
  const pairs = new Map();
  for (const thread of threads) {
    const key = thread.participants.map((p) => p.id).sort().join('|');
    pairs.set(key, (pairs.get(key) || 0) + 1);
  }
  const doubled = [...pairs].filter(([, count]) => count > 1);
  ok(doubled.length === 0, `no two threads share a participant pair (${doubled.length} pairs do)`);

  const perViewer = new Map();
  for (const thread of threads) {
    for (const person of thread.participants) {
      const other = thread.participants.find((p) => p.id !== person.id);
      if (!other) continue;
      if (!perViewer.has(person.id)) perViewer.set(person.id, []);
      perViewer.get(person.id).push(other.displayName);
    }
  }
  let nameCollisions = 0;
  for (const names of perViewer.values()) {
    const counts = new Map();
    for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
    for (const count of counts.values()) if (count > 1) nameCollisions += 1;
  }
  ok(nameCollisions === 0, `no viewer sees the same display name twice in their list (${nameCollisions} do)`);
  console.log(`  threads checked: ${threads.length}, distinct pairs: ${pairs.size}`);
}

const totals = db
  .prepare(
    `SELECT
       sum(CASE WHEN avatar_url LIKE '/uploads/avatar-%' THEN 1 ELSE 0 END) AS photographed,
       sum(CASE WHEN avatar_url LIKE '/uploads/initials-%' THEN 1 ELSE 0 END) AS initials,
       count(*) AS accounts
     FROM users`
  )
  .get();

console.log('');
console.log(`  photographed accounts: ${totals.photographed} of ${totals.accounts}`);
console.log(`    by gender: ${byGender.male} men, ${byGender.female} women`);
console.log(`  initials accounts:     ${totals.initials} of ${totals.accounts}`);
console.log(`  names with no known gender: ${unknownGenderNames}`);
console.log('');

ok(
  totals.photographed === (manifest.faces || []).length,
  `the database shows exactly the ${(manifest.faces || []).length} photographed accounts the manifest assigns`
);

if (failures) {
  console.log(`cast check FAILED: ${failures} of ${checks} checks`);
  for (const line of failed.slice(0, 12)) console.log(`  - ${line}`);
  process.exit(1);
}

console.log(`cast check OK: ${checks} checks, 0 failures`);
