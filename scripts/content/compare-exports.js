'use strict';

/**
 * Two exports, side by side: what survived and what was re-rolled.
 *
 * The number that decides whether a bundle is worth reading is how many comment ids
 * it shares with the one before it. A comment that exists in one export keeps its id
 * and its text in the next unless it was deliberately changed.
 */
const fs = require('fs');
const path = require('path');

const [left, right] = process.argv.slice(2);
if (!left || !right) {
  console.error('usage: node scripts/content/compare-exports.js <older-export-dir> <newer-export-dir>');
  process.exit(2);
}
const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).items || [];
const ids = (items) => new Set(items.map((item) => item.id));
const share = (a, b) => {
  let common = 0;
  for (const id of a) if (b.has(id)) common += 1;
  return common;
};
const pct = (n, d) => `${((n / d) * 100).toFixed(1)}%`;

const oldPosts = read(left, 'posts.json');
const newPosts = read(right, 'posts.json');
const oldComments = read(left, 'comments.json');
const newComments = read(right, 'comments.json');

const oldPostIds = ids(oldPosts);
const newPostIds = ids(newPosts);
const oldCommentIds = ids(oldComments);
const newCommentIds = ids(newComments);

const oldById = new Map(oldComments.map((c) => [c.id, c]));
const bodyOf = (c) => String(c.content || '').replace(/\s*@[\w.]+\s*/g, ' ').trim();
let sameBody = 0;
let changedBody = 0;
for (const comment of newComments) {
  const before = oldById.get(comment.id);
  if (!before) continue;
  if (bodyOf(before) === bodyOf(comment)) sameBody += 1;
  else changedBody += 1;
}
const oldBodies = new Set(oldComments.map(bodyOf));
const newBodies = new Set(newComments.map(bodyOf));
const sharedIds = share(oldCommentIds, newCommentIds);

console.log(`posts      ${oldPosts.length} -> ${newPosts.length} | shared ids ${share(oldPostIds, newPostIds)}`);
console.log(`comments   ${oldComments.length} -> ${newComments.length} | shared ids ${sharedIds} (${pct(sharedIds, newComments.length)} of the new file)`);
console.log(`           ids kept with the same body ${sameBody}, ids kept with a changed body ${changedBody}`);
console.log(`bodies     distinct ${oldBodies.size} -> ${newBodies.size} | shared ${[...newBodies].filter((b) => oldBodies.has(b)).length}`);
