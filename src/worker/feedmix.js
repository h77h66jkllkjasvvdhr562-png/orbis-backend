'use strict';

/**
 * The mixed scroll, wired into the feed.
 *
 * `/feed?scope=global` is the one scroll the app opens on, so it is the one
 * place the mixer has to act. The route still decides visibility and scope; this
 * module only decides order, over a window of recent rows rather than the whole
 * table, because a mixer needs something to choose between.
 *
 * Paging stays stable while the order is not: the cursor pins the newest row of
 * the window it was built from and the offset inside the ordered window, so a
 * post published between two requests lands on the next window instead of
 * shifting every page underneath the reader.
 */

const db = require('../db');
const mixer = require('./mixer');
const profile = require('./profile');

// The window has to cover the shelf, not just the last hour of ingestion: at 90
// the newest backfill batch owned every card and the older kinds never appeared.
const WINDOW = 400;
// How long an item is kept away from the reader who already saw it.
const REPEAT_HOLD_HOURS = 24;

function kindOfRow(row) {
  // The item's kind is its category, which is now the taxonomy row rather than
  // a shape: news, sport, comedy, horror, long_film and the rest.
  const kinds = require('./kinds');
  if (row.category) return kinds.kindOfCategory(row.category);
  if (row.kind === 'reel') return 'sport';
  return 'news';
}

/** Club, score and kind for a page of rows, in one query rather than one each. */
function annotate(rows) {
  const ids = rows.map((row) => row.id);
  const map = new Map();
  if (!ids.length) return map;
  const placeholders = ids.map(() => '?').join(',');
  const desk = db
    .prepare(`SELECT post_id, club_id, quality_score, velocity FROM worker_clips WHERE post_id IN (${placeholders})`)
    .all(...ids);
  for (const row of desk) {
    map.set(row.post_id, {
      subjectId: row.club_id || null,
      subjectKind: row.club_id ? 'club' : null,
      score: Number(row.quality_score) || 0,
      velocity: Number(row.velocity) || 0,
    });
  }
  return map;
}

function toMixItems(rows, affinities = null) {
  const extra = annotate(rows);
  return rows.map((row) => {
    const meta = extra.get(row.id) || { subjectId: null, score: 0, subjectKind: null };
    const base = {
      id: row.id,
      row,
      kind: kindOfRow(row),
      subjectId: meta.subjectId,
      subjectKind: meta.subjectKind,
      // The trend axis is part of relevance: how fast this is being talked about,
      // not how recently it was published.
      score: meta.score + Math.min(20, (meta.velocity || 0) / 5),
      velocity: meta.velocity || 0,
      createdAt: row.created_at,
    };
    // The profile is the relevance term. With no signals it adds nothing and the
    // scroll is exactly what it was before, so a new account is not an empty one.
    const lift = profile.bonusFor(base, affinities);
    return { ...base, score: base.score + lift.bonus, affinity: lift };
  });
}

/**
 * One mixed page.
 * @returns {{rows: object[], nextCursor: object|null, mix: object}}
 */
function page({ listPosts, getById, conditions, params, viewerId, limit, cursor, affinities = null }) {
  let newest = cursor ? { c: cursor.n, i: cursor.ni } : null;
  let offset = cursor ? Number(cursor.o) || 0 : 0;

  // A later page serves the picks the first page already decided on. Rebuilding
  // the window and re-ordering it is not the same list — the anchor is
  // exclusive, so one row is missing and every index shifts — and the reader
  // would see an item twice. The cursor carries the remaining picks instead.
  if (cursor && Array.isArray(cursor.p) && cursor.p.length) {
    const rows = cursor.p.map((id) => getById(id)).filter(Boolean);
    const next = cursor.p.slice(rows.length);
    return {
      rows,
      nextCursor: next.length ? { c: cursor.c, i: cursor.i, n: cursor.n, ni: cursor.ni, o: 0, p: next } : null,
      mix: { window: rows.length, returned: rows.length, forced: 0, kinds: {}, rules: mixer.RULES, continued: true },
    };
  }

  let result = listPosts({ viewerId, conditions, params, limit: WINDOW, cursor: newest });
  let rows = result.rows;
  if (!newest && rows.length) newest = { c: rows[0].created_at, i: rows[0].id };

  // The reader has walked past this window: move down to the next one and start
  // again at its first pick.
  let guard = 0;
  while (rows.length && offset >= rows.length && guard < 20) {
    guard += 1;
    const anchor = { c: rows[rows.length - 1].created_at, i: rows[rows.length - 1].id };
    result = listPosts({ viewerId, conditions, params, limit: WINDOW, cursor: anchor });
    rows = result.rows;
    newest = anchor;
    offset = 0;
  }

  let all = toMixItems(rows, affinities);
  // Never the same item twice for the same reader: anything served to them in
  // the last day is held back.
  let held = 0;
  const seen = viewerId
    ? new Set(
        db
          .prepare('SELECT post_id FROM feed_serves WHERE user_id = ? AND at >= ?')
          .all(viewerId, new Date(Date.now() - REPEAT_HOLD_HOURS * 3600 * 1000).toISOString())
          .map((row) => row.post_id)
      )
    : new Set();
  const keep = (items) => items.filter((item) => !seen.has(item.id));
  let candidates = keep(all);
  held += all.length - candidates.length;
  // If the hold ate the page, walk on to the next window instead of handing
  // back a short page with no cursor. The hold is not a reason to stop the
  // scroll; it is a reason to look further down.
  let pulls = 0;
  while (candidates.length < limit && result.nextCursor && rows.length && pulls < 8) {
    pulls += 1;
    const anchor = { c: rows[rows.length - 1].created_at, i: rows[rows.length - 1].id };
    result = listPosts({ viewerId, conditions, params, limit: WINDOW, cursor: anchor });
    rows = result.rows;
    if (!rows.length) break;
    newest = anchor;
    const more = toMixItems(rows, affinities);
    all = all.concat(more);
    const kept = keep(more);
    held += more.length - kept.length;
    candidates = candidates.concat(kept);
  }
  const ordered = mixer.order(candidates);
  const slice = ordered.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < ordered.length || Boolean(result.nextCursor);
  const windowOldest = rows[rows.length - 1];

  const remaining = ordered.slice(nextOffset).map((item) => item.id);
  // Record what was served, so the same item does not come back to this reader.
  if (viewerId && slice.length) {
    const requestId = `req_${Math.random().toString(36).slice(2, 12)}`;
    const at = new Date().toISOString();
    const insert = db.prepare('INSERT INTO feed_serves (request_id, user_id, post_id, kind, at) VALUES (?, ?, ?, ?, ?)');
    for (const item of slice) insert.run(requestId, viewerId, item.id, item.kind, at);
  }

  const nextCursor =
    remaining.length && windowOldest && newest
      // The cursor carries a short run of decided picks and an offset. Carrying
      // every remaining pick made the cursor 14 KB with a 400-row window, and
      // the next request came back 431 Request Header Fields Too Large.
      ? { c: windowOldest.created_at, i: windowOldest.id, n: newest.c, ni: newest.i, o: nextOffset, p: remaining.slice(0, 40) }
      : null;

  return {
    rows: slice.map((item) => item.row),
    nextCursor,
    mix: {
      personalised: Boolean(affinities && affinities.hasSignals),
      heldForRepeat: held,
      window: rows.length,
      returned: slice.length,
      forced: slice.filter((item) => item.forced).length,
      kinds: slice.reduce((acc, item) => ({ ...acc, [item.kind]: (acc[item.kind] || 0) + 1 }), {}),
      rules: mixer.RULES,
    },
  };
}

module.exports = { page, annotate, WINDOW };
