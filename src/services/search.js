'use strict';

/**
 * Content search over post text, comment text and author names.
 *
 * Arabic first: text is normalised before indexing and before querying, so
 * ordinary spellings find each other (أ/إ/آ -> ا, ى -> ي, ة -> ه, ؤ -> و,
 * ئ -> ي, harakat and tatweel removed). The normalised text is what gets
 * indexed; the original text is kept alongside so snippets and highlights show
 * the user's own spelling, not the normalised form.
 *
 * Engine: SQLite FTS5 when this build of SQLite has it (it does with
 * better-sqlite3 11), otherwise the same table is created as a plain table and
 * searched with LIKE, ranked in JS. Both engines return the same shape.
 */

const db = require('../db');
const config = require('../config');
const visibility = require('./visibility');

const MARK_OPEN = '⟦';
const MARK_CLOSE = '⟧';

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
// Harakat, Quranic marks, superscript alef, tatweel.
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
// Alef family (آ أ إ ٱ ٲ ٳ) -> bare alef.
const ALEF_FAMILY = /[\u0622\u0623\u0625\u0671\u0672\u0673]/g;
// Arabic-Indic and extended Arabic-Indic digits.
const AR_DIGITS = /[\u0660-\u0669]/g;
const FA_DIGITS = /[\u06F0-\u06F9]/g;

/**
 * Normalise Arabic (and everything else) for matching.
 * Lengths may change, so this is for matching only; never for display.
 */
function normalizeArabic(input) {
  if (input === null || input === undefined) return '';
  return String(input)
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(DIACRITICS, '')
    .replace(ALEF_FAMILY, '\u0627')
    .replace(/\u0649/g, '\u064A') // ى -> ي
    .replace(/\u06CC/g, '\u064A') // Persian yeh -> ي
    .replace(/\u0626/g, '\u064A') // ئ -> ي
    .replace(/\u0624/g, '\u0648') // ؤ -> و
    .replace(/\u0629/g, '\u0647') // ة -> ه
    .replace(/\u06A9/g, '\u0643') // Persian kaf -> ك
    .replace(AR_DIGITS, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(FA_DIGITS, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split normalised text into matchable tokens. */
function tokenize(normalized) {
  return normalized
    .split(/[^\p{L}\p{N}]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1)
    .slice(0, 12);
}

// ---------------------------------------------------------------------------
// Index storage
// ---------------------------------------------------------------------------

const DOC_COLUMNS = [
  'body',
  'author_name',
  'body_raw',
  'author_name_raw',
  'doc_id',
  'kind',
  'post_id',
  'comment_id',
  'author_id',
  'created_at',
];

let ftsAvailable = false;

function initIndex() {
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS search_docs USING fts5(
        body, author_name,
        body_raw UNINDEXED, author_name_raw UNINDEXED,
        doc_id UNINDEXED, kind UNINDEXED, post_id UNINDEXED,
        comment_id UNINDEXED, author_id UNINDEXED, created_at UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    `);
    ftsAvailable = true;
  } catch (err) {
    // Older or custom SQLite builds without FTS5: same columns, plain table.
    db.exec(`
      CREATE TABLE IF NOT EXISTS search_docs (
        body TEXT, author_name TEXT,
        body_raw TEXT, author_name_raw TEXT,
        doc_id TEXT, kind TEXT, post_id TEXT,
        comment_id TEXT, author_id TEXT, created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_search_docs_doc ON search_docs(doc_id);
    `);
    ftsAvailable = false;
  }
}

initIndex();

// SEARCH_ENGINE=like forces the LIKE path even where FTS5 exists, so the
// fallback can be exercised and compared.
if (config.search && config.search.engine === 'like') {
  ftsAvailable = false;
}

const deleteDocStmt = db.prepare('DELETE FROM search_docs WHERE doc_id = ?');
const insertDocStmt = db.prepare(`
  INSERT INTO search_docs (${DOC_COLUMNS.join(', ')})
  VALUES (${DOC_COLUMNS.map((c) => `@${c}`).join(', ')})
`);
const countDocsStmt = db.prepare('SELECT COUNT(*) AS n FROM search_docs');

function writeDoc(doc) {
  deleteDocStmt.run(doc.doc_id);
  insertDocStmt.run({
    body: normalizeArabic(doc.body_raw),
    author_name: normalizeArabic(doc.author_name_raw),
    body_raw: doc.body_raw || '',
    author_name_raw: doc.author_name_raw || '',
    doc_id: doc.doc_id,
    kind: doc.kind,
    post_id: doc.post_id || null,
    comment_id: doc.comment_id || null,
    author_id: doc.author_id || null,
    created_at: doc.created_at,
  });
}

const selectPostForIndex = db.prepare(`
  SELECT p.id, p.content, p.created_at, p.user_id,
         u.username, u.display_name
  FROM posts p JOIN users u ON u.id = p.user_id
  WHERE p.id = ? AND p.deleted_at IS NULL
`);
const selectCommentForIndex = db.prepare(`
  SELECT c.id, c.content, c.created_at, c.post_id, c.user_id,
         u.username, u.display_name
  FROM comments c JOIN users u ON u.id = c.user_id
  WHERE c.id = ? AND c.deleted_at IS NULL
`);

function indexPost(postId) {
  const row = selectPostForIndex.get(postId);
  if (!row) {
    deleteDocStmt.run(postId);
    return;
  }
  writeDoc({
    doc_id: row.id,
    kind: 'post',
    post_id: row.id,
    comment_id: null,
    author_id: row.user_id,
    body_raw: row.content || '',
    author_name_raw: `${row.username} ${row.display_name}`,
    created_at: row.created_at,
  });
}

function indexComment(commentId) {
  const row = selectCommentForIndex.get(commentId);
  if (!row) {
    deleteDocStmt.run(commentId);
    return;
  }
  writeDoc({
    doc_id: row.id,
    kind: 'comment',
    post_id: row.post_id,
    comment_id: row.id,
    author_id: row.user_id,
    body_raw: row.content || '',
    author_name_raw: `${row.username} ${row.display_name}`,
    created_at: row.created_at,
  });
}

function removeDoc(docId) {
  deleteDocStmt.run(docId);
}

/** Remove a post and every comment of that post from the index. */
function removePostDocs(postId) {
  db.prepare("DELETE FROM search_docs WHERE doc_id = ? OR post_id = ?").run(postId, postId);
}

/** Refresh the author name stored on every doc by this user. */
function reindexAuthor(userId) {
  const user = db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(userId);
  if (!user) return;
  const docs = db
    .prepare('SELECT doc_id, kind, post_id, comment_id, body_raw, created_at FROM search_docs WHERE author_id = ?')
    .all(userId);
  const rawName = `${user.username} ${user.display_name}`;
  for (const doc of docs) {
    writeDoc({
      doc_id: doc.doc_id,
      kind: doc.kind,
      post_id: doc.post_id,
      comment_id: doc.comment_id,
      author_id: userId,
      body_raw: doc.body_raw,
      author_name_raw: rawName,
      created_at: doc.created_at,
    });
  }
}

/** Wipe and rebuild the whole index from posts and comments. */
function rebuildIndex() {
  db.exec('DELETE FROM search_docs');
  const posts = db
    .prepare('SELECT id FROM posts WHERE deleted_at IS NULL')
    .all()
    .map((r) => r.id);
  for (const id of posts) indexPost(id);
  const comments = db
    .prepare('SELECT id FROM comments WHERE deleted_at IS NULL')
    .all()
    .map((r) => r.id);
  for (const id of comments) indexComment(id);
  return { posts: posts.length, comments: comments.length };
}

/** Upgrade path: an existing database that predates the index gets filled. */
function ensureIndexPopulated() {
  const docs = countDocsStmt.get().n;
  if (docs > 0) return null;
  const posts = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE deleted_at IS NULL').get().n;
  const comments = db.prepare('SELECT COUNT(*) AS n FROM comments WHERE deleted_at IS NULL').get().n;
  if (posts === 0 && comments === 0) return null;
  return rebuildIndex();
}

// ---------------------------------------------------------------------------
// Snippets and highlights (built from the ORIGINAL text)
// ---------------------------------------------------------------------------

// \p{M} keeps Arabic harakat attached to their letter, so a word like
// مُحَمَّد is one word and normalises to محمد instead of splitting into pieces.
const WORD_RE = /[\p{L}\p{N}\p{M}]+/gu;

function wordsOf(text) {
  const out = [];
  WORD_RE.lastIndex = 0;
  let match;
  while ((match = WORD_RE.exec(text)) !== null) {
    out.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return out;
}

function wordMatches(word, tokens) {
  const norm = normalizeArabic(word);
  return tokens.some((token) => norm === token || norm.startsWith(token));
}

/**
 * Build a short excerpt around the first match, wrapping every matched word in
 * ⟦ ⟧. `highlights` lists the matched words exactly as the user wrote them.
 */
function buildSnippet(rawText, tokens, { maxWords = 16, maxChars = 220 } = {}) {
  const text = String(rawText || '');
  const words = wordsOf(text);
  const matchedIndexes = [];
  words.forEach((word, i) => {
    if (wordMatches(word.text, tokens)) matchedIndexes.push(i);
  });

  if (matchedIndexes.length === 0) {
    const plain = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
    return { snippet: plain, highlights: [] };
  }

  const first = matchedIndexes[0];
  const from = Math.max(0, first - Math.floor(maxWords / 3));
  const to = Math.min(words.length, from + maxWords);
  const startOffset = words[from].start;
  const endOffset = words[to - 1].end;

  let out = '';
  let cursor = startOffset;
  for (const i of matchedIndexes) {
    if (i < from || i >= to) continue;
    out += text.slice(cursor, words[i].start);
    out += MARK_OPEN + text.slice(words[i].start, words[i].end) + MARK_CLOSE;
    cursor = words[i].end;
  }
  out += text.slice(cursor, endOffset);

  let snippet = out;
  if (snippet.length > maxChars) snippet = `${snippet.slice(0, maxChars)}…`;
  if (startOffset > 0) snippet = `…${snippet}`;
  if (endOffset < text.length && !snippet.endsWith('…')) snippet = `${snippet}…`;

  return {
    snippet,
    highlights: matchedIndexes.filter((i) => i >= from && i < to).map((i) => words[i].text),
  };
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

// bm25 weights, one per column: body, author_name, then the UNINDEXED columns.
const BM25_WEIGHTS = [1.0, 2.0, 0, 0, 0, 0, 0, 0, 0, 0];

function ftsMatchExpression(tokens) {
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

function likePatterns(tokens) {
  return tokens.map((t) => `%${t.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
}

/**
 * Rows the viewer may see: never a blocked pair, and a friends-only account's
 * posts only when the viewer is the author or a mutual friend. Based on the
 * POST author, so a comment on a hidden post stays hidden too.
 */
function visibleFilter(viewerId) {
  if (!viewerId) return { sql: '1 = 1', params: {} };
  // One rule, one place: the same fragment every post read uses, expressed over
  // the search document's post id. Hand-copying it here is how the group clause
  // went missing before.
  return {
    sql: visibility.visiblePostIdSql('search_docs.post_id'),
    params: { me: viewerId },
  };
}

function runFts(tokens, limit, offset, viewerId) {
  const match = ftsMatchExpression(tokens);
  const visible = visibleFilter(viewerId);
  const sql = `
    SELECT doc_id, kind, post_id, comment_id, author_id, created_at,
           body_raw, author_name_raw,
           bm25(search_docs, ${BM25_WEIGHTS.join(', ')}) AS rank
    FROM search_docs
    WHERE search_docs MATCH @match AND ${visible.sql}
    ORDER BY rank
    LIMIT @limit OFFSET @offset
  `;
  const rows = db.prepare(sql).all({ match, limit, offset, ...visible.params });
  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM search_docs WHERE search_docs MATCH @match AND ${visible.sql}`)
    .get({ match, ...visible.params }).n;
  return { rows, total };
}

function runLike(tokens, limit, offset, viewerId) {
  const patterns = likePatterns(tokens);
  const visible = visibleFilter(viewerId);
  const where = `${patterns
    .map((_, i) => `(body LIKE @p${i} ESCAPE '\\' OR author_name LIKE @p${i} ESCAPE '\\')`)
    .join(' AND ')} AND ${visible.sql}`;
  const bind = { limit: 2000, ...visible.params };
  patterns.forEach((p, i) => {
    bind[`p${i}`] = p;
  });

  const candidates = db
    .prepare(
      `SELECT doc_id, kind, post_id, comment_id, author_id, created_at, body, author_name, body_raw, author_name_raw
       FROM search_docs
       WHERE ${where}
       LIMIT @limit`
    )
    .all(bind);

  // Rank in JS: every token found in the body counts 1, every token found in the
  // author name counts 2, and a doc matching all tokens beats a partial match.
  const scored = candidates.map((row) => {
    let score = 0;
    let allTokens = true;
    for (const token of tokens) {
      const inBody = row.body.includes(token);
      const inAuthor = row.author_name.includes(token);
      if (inBody) score += 1;
      if (inAuthor) score += 2;
      if (!inBody && !inAuthor) allTokens = false;
    }
    if (allTokens) score += 3;
    return { ...row, score };
  });

  scored.sort((a, b) => b.score - a.score || String(b.created_at).localeCompare(String(a.created_at)));
  return { rows: scored.slice(offset, offset + limit), total: scored.length };
}

/**
 * @returns {{items: object[], total: number, engine: string, query: object}}
 */
function search({ q, limit, offset, viewerId }) {
  const normalized = normalizeArabic(q);
  const tokens = tokenize(normalized);
  const queryInfo = { raw: q, normalized, tokens };

  if (tokens.length === 0) {
    return { rows: [], total: 0, engine: ftsAvailable ? 'fts5' : 'like', query: queryInfo };
  }

  const { rows, total } = ftsAvailable
    ? runFts(tokens, limit, offset, viewerId)
    : runLike(tokens, limit, offset, viewerId);

  const hits = rows.map((row) => {
    const bodyResult = buildSnippet(row.body_raw, tokens);
    const authorResult = buildSnippet(row.author_name_raw, tokens, { maxWords: 8, maxChars: 80 });

    const matchedFields = [];
    if (bodyResult.highlights.length > 0) {
      matchedFields.push(row.kind === 'comment' ? 'comment_text' : 'post_text');
    }
    if (authorResult.highlights.length > 0) matchedFields.push('author_name');
    if (matchedFields.length === 0) {
      matchedFields.push(row.kind === 'comment' ? 'comment_text' : 'post_text');
    }

    const primaryField = matchedFields[0];
    const useAuthorSnippet = primaryField === 'author_name';

    return {
      docId: row.doc_id,
      kind: row.kind,
      postId: row.post_id,
      commentId: row.comment_id || null,
      authorId: row.author_id,
      matchedField: primaryField,
      matchedFields,
      snippet: useAuthorSnippet ? authorResult.snippet : bodyResult.snippet,
      highlights: useAuthorSnippet ? authorResult.highlights : bodyResult.highlights,
      authorName: row.author_name_raw,
      createdAt: row.created_at,
      score: typeof row.rank === 'number' ? Math.round(-row.rank * 1000) / 1000 : row.score,
    };
  });

  return { rows: hits, total, engine: ftsAvailable ? 'fts5' : 'like', query: queryInfo };
}

module.exports = {
  normalizeArabic,
  tokenize,
  indexPost,
  indexComment,
  removeDoc,
  removePostDocs,
  reindexAuthor,
  rebuildIndex,
  ensureIndexPopulated,
  buildSnippet,
  search,
  MARK_OPEN,
  MARK_CLOSE,
  isFtsAvailable: () => ftsAvailable,
};
