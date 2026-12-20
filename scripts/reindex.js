'use strict';

/**
 * Rebuild the content search index from scratch.
 *
 *   npm run reindex
 *
 * Run this after changing the Arabic normalisation rules, or if the index and
 * the posts ever disagree.
 */

const search = require('../src/services/search');
const db = require('../src/db');

const result = search.rebuildIndex();
// eslint-disable-next-line no-console
console.log(
  `Search index rebuilt: ${result.posts} posts, ${result.comments} comments (engine: ${
    search.isFtsAvailable() ? 'FTS5' : 'LIKE fallback'
  })`
);

db.close();
