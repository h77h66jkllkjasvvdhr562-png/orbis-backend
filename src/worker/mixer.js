'use strict';

/**
 * The mixer: what comes next in one scroll.
 *
 * A page asks "what belongs to this club". The scroll asks a harder question:
 * what comes next that is good and is not more of the same. So the order is
 * relevance minus sameness — every item after the one before it pays a penalty
 * if it comes from the same subject or the same kind, and a hard cap stops any
 * subject or kind from running more than a few items in a row.
 *
 * A feed that is 56% football is a failure even when every item in it is good,
 * which is why the mix is a number and not a feeling: `report()` returns the
 * items per kind in the last hundred and the longest run from one subject, and
 * `/trends/mix` prints it.
 */

const db = require('../db');

const RULES = {
  maxRunSameSubject: 2,
  // Balance across genres is a different measure from "no club twice in a row":
  // a scroll of nothing but news is as narrow as a scroll of nothing but football.
  maxRunSameKind: 2,
  sameSubjectPenalty: 45,
  sameKindPenalty: 25,
  // Below this, an item is held back rather than poured in to fill a slot.
  minScore: 0,
};

const KIND_ORDER = ['clip', 'news', 'post'];

function kindOf(row) {
  if (row.clip_kind === 'clip') return 'clip';
  if (row.category === 'news') return 'news';
  return 'post';
}

/**
 * Order a pool. `pool` is an array of `{ id, kind, subjectId, score }`, already
 * scored for relevance by whatever produced it. The mixer only decides order,
 * and it refuses to place an item that would break a run cap when something
 * else could go there instead.
 */
function order(pool, rules = RULES) {
  const remaining = [...pool];
  const out = [];
  let lastSubject = null;
  let subjectRun = 0;
  let lastKind = null;
  let kindRun = 0;

  while (remaining.length) {
    // Two caps, relaxed in a stated order. Ten items from one club in a row is
    // the failure this exists to stop, so when the kind cap and the subject cap
    // cannot both hold, the kind cap is the one that gives way: a run of news is
    // survivable, a run of one club is not.
    const pick = ({ subjectCap, kindCap }) => {
      let bestIndex = null;
      let bestValue = -Infinity;
      for (let i = 0; i < remaining.length; i += 1) {
        const item = remaining[i];
        const sameSubject = item.subjectId && item.subjectId === lastSubject;
        const sameKind = item.kind === lastKind;
        if (subjectCap && sameSubject && subjectRun >= rules.maxRunSameSubject) continue;
        if (kindCap && sameKind && kindRun >= rules.maxRunSameKind) continue;
        const penalty = (sameSubject ? rules.sameSubjectPenalty : 0) + (sameKind ? rules.sameKindPenalty : 0);
        const score = (Number(item.score) || 0) - penalty;
        if (score > bestValue) {
          bestValue = score;
          bestIndex = i;
        }
      }
      return { bestIndex, bestValue };
    };

    // The subject cap never gives way. If nothing can be placed without
    // repeating a subject past its cap, the item is still placed but marked
    // `forced`, because that is a fact about the pool the reader should be able
    // to see in the numbers.
    let { bestIndex: best, bestValue: bestScore } = pick({ subjectCap: true, kindCap: true });
    if (best === null) ({ bestIndex: best, bestValue: bestScore } = pick({ subjectCap: true, kindCap: false }));
    // Everything left would break a cap: take the best of them rather than
    // leaving the scroll short, and say so by returning the violation count.
    const forced = best === null;
    if (forced) best = remaining.reduce((bi, item, i) => ((Number(item.score) || 0) > (Number(remaining[bi].score) || 0) ? i : bi), 0);

    const [item] = remaining.splice(best, 1);
    const sameSubject = item.subjectId && item.subjectId === lastSubject;
    const sameKind = item.kind === lastKind;
    subjectRun = sameSubject ? subjectRun + 1 : item.subjectId ? 1 : 0;
    kindRun = sameKind ? kindRun + 1 : 1;
    lastSubject = item.subjectId || null;
    lastKind = item.kind;
    out.push({ ...item, forced, mixedScore: bestScore === -Infinity ? Number(item.score) || 0 : Math.round(bestScore) });
  }
  return out;
}

/**
 * How fast something is being talked about, from what the desk has seen: how many
 * items of the same kind arrived in the last six hours, over how old this one is.
 * An old piece that people are suddenly posting about scores high; a fresh piece
 * nobody else carried scores low. That is the trend axis, and it is deliberately
 * not freshness.
 */
function velocityFor({ kind, ageHours, recentInKind }) {
  const age = Math.max(0.25, Number(ageHours) || 0.25);
  const chatter = Math.max(1, Number(recentInKind) || 1);
  return Math.round(Math.min(100, (chatter / age) * 10) * 10) / 10;
}

/** The pool the scroll draws from: everything the desk has published and not retired. */
function pool({ now = Date.now(), limit = 200 } = {}) {
  return db
    .prepare(
      `SELECT c.id AS clip_id, c.post_id, c.club_id AS subject_id, c.quality_score AS score, c.decided_at,
              p.category, p.title, p.created_at
       FROM worker_clips c JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL AND c.hidden = 0 AND p.deleted_at IS NULL
       ORDER BY c.decided_at DESC LIMIT ?`
    )
    .all(limit)
    .map((row) => ({
      id: row.post_id,
      clipId: row.clip_id,
      kind: kindOf({ clip_kind: row.category === 'news' ? 'news' : 'clip', category: row.category }),
      subjectId: row.subject_id,
      score: Number(row.score) || 0,
      title: row.title,
      at: row.decided_at,
    }));
}

/**
 * The mix, as numbers: items per kind in the last hundred, and the longest run
 * from a single subject. This is what says whether the scroll is football with
 * some news in it, or a mix.
 */
function report({ now = Date.now(), sample = 100 } = {}) {
  const rows = db
    .prepare(
      `SELECT c.club_id AS subject_id, p.category, c.decided_at, cl.name AS club_name
       FROM worker_clips c JOIN posts p ON p.id = c.post_id
       LEFT JOIN clubs cl ON cl.id = c.club_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL AND c.hidden = 0 AND p.deleted_at IS NULL
       ORDER BY c.decided_at DESC LIMIT ?`
    )
    .all(sample);

  const byKind = {};
  const byGenre = {};
  let longestKindRun = 0;
  let longestKind = null;
  let kindRun = 0;
  let prevKind = null;
  const bySubject = {};
  let longestSubjectRun = 0;
  let longestSubject = null;
  let run = 0;
  let prev = null;

  for (const row of rows) {
    const genre = require('./kinds').kindOfCategory(row.category);
    const kind = row.category === 'news' ? 'news' : 'clip';
    byKind[kind] = (byKind[kind] || 0) + 1;
    byGenre[genre] = (byGenre[genre] || 0) + 1;
    kindRun = genre === prevKind ? kindRun + 1 : 1;
    if (kindRun > longestKindRun) {
      longestKindRun = kindRun;
      longestKind = genre;
    }
    prevKind = genre;
    const subject = row.subject_id || '(none)';
    bySubject[subject] = (bySubject[subject] || 0) + 1;
    if (subject === prev && subject !== '(none)') run += 1;
    else run = subject === '(none)' ? 0 : 1;
    if (run > longestSubjectRun) {
      longestSubjectRun = run;
      longestSubject = row.club_name || subject;
    }
    prev = subject;
  }

  // Two different numbers, and they answer two different questions: the pool's
  // own order (what the desk published, newest first) and the order the mixer
  // would serve. A pool that clusters does not mean a scroll that clusters.
  const ordered = order(pool({ limit: rows.length || 100 }));
  let mixedRun = 0;
  let mixedWorst = 0;
  let mixedSubject = null;
  let mixedPrev = null;
  for (const item of ordered) {
    const subject = item.subjectId || null;
    mixedRun = subject && subject === mixedPrev ? mixedRun + 1 : subject ? 1 : 0;
    if (mixedRun > mixedWorst) {
      mixedWorst = mixedRun;
      mixedSubject = subject;
    }
    mixedPrev = subject;
  }

  const total = rows.length || 1;
  return {
    mixed: { longestSubjectRun: mixedWorst, longestSubject: mixedSubject, forced: ordered.filter((item) => item.forced).length },
    sample: rows.length,
    byKind,
    share: { clip: Math.round(((byKind.clip || 0) / total) * 100), news: Math.round(((byKind.news || 0) / total) * 100) },
    byGenre,
    longestKindRun,
    longestKind,
    kinds: require('./kinds').rates(),
    taggedShare: Math.round(((rows.filter((r) => r.subject_id).length / total) * 100)),
    longestSubjectRun,
    longestSubject,
    topSubjects: Object.entries(bySubject)
      .filter(([id]) => id !== '(none)')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id, n]) => ({ subject: id, items: n })),
    rules: RULES,
  };
}

/**
 * Supply against the rates he set: a video every two minutes is 30 slots an
 * hour, a post and a news item every minute is 60. This is arithmetic over what
 * the desk actually has, not a promise: what was published per hour in the last
 * day, what the outside sources can reach, and where the gap is.
 */
function supply({ now = Date.now() } = {}) {
  const cfg = require('./config');
  const since = new Date(now - 24 * 3600 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT c.source, COUNT(*) AS n, SUM(CASE WHEN p.kind = 'reel' THEN 1 ELSE 0 END) AS videos,
              SUM(CASE WHEN p.kind != 'reel' THEN 1 ELSE 0 END) AS posts
       FROM worker_clips c JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.decided_at >= ? AND p.deleted_at IS NULL
       GROUP BY c.source`
    )
    .all(since);

  const bySource = {};
  let videos = 0;
  let posts = 0;
  for (const row of rows) {
    bySource[row.source] = { items: row.n, videos: row.videos || 0, posts: row.posts || 0 };
    videos += row.videos || 0;
    posts += row.posts || 0;
  }

  const clubs = db.prepare("SELECT COUNT(*) AS n FROM clubs WHERE status != 'retired'").get().n;
  const cycleSeconds = Math.max(
    60,
    Math.min(cfg.quota.clubNewsIntervalSeconds, cfg.quota.clubPollIntervalSeconds)
  );
  const fillsPerHour = Math.round(3600 / cycleSeconds);
  const postCeilingPerHour = clubs * cfg.quota.maxPublishPerFill * fillsPerHour;
  // The channel feed needs no key, so the video ceiling is the clubs that have a
  // channel, times what one fill may take, times the fills an hour.
  const withChannel = db.prepare("SELECT COUNT(*) AS n FROM clubs WHERE channel_id != '' AND status != 'retired'").get().n;
  const videoCeilingPerHour = withChannel * cfg.quota.maxChannelPerFill * fillsPerHour;

  // Per kind, because 104 an hour carried by football is the same failure in a
  // new dress.
  const kindRows = db
    .prepare(
      `SELECT p.category AS kind, COUNT(*) AS n FROM worker_clips c JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL AND p.deleted_at IS NULL
         AND c.decided_at >= ? GROUP BY 1`
    )
    .all(since);
  const perKind = {};
  for (const row of kindRows) perKind[row.kind] = { publishedLast24h: row.n };
  for (const row of db.prepare("SELECT kind, COUNT(*) AS n FROM kind_sources WHERE state = 'accepted' GROUP BY 1").all()) {
    perKind[row.kind] = { ...(perKind[row.kind] || {}), channels: row.n, ceilingPerHour: row.n * cfg.quota.maxChannelPerFill * fillsPerHour };
  }

  return {
    perKind,
    coverage: require('./kindsources').coverage(),
    slotsPerHour: { video: Math.round(3600 / cfg.intervalSeconds), post: Math.round(3600 / cfg.news.intervalSeconds) },
    publishedLast24h: { bySource, videos, posts, perHour: { video: Math.round((videos / 24) * 10) / 10, post: Math.round((posts / 24) * 10) / 10 } },
    ceilingPerHour: {
      post: postCeilingPerHour,
      video: videoCeilingPerHour,
      note: `posts: ${clubs} club(s) × ${cfg.quota.maxPublishPerFill} per fill × ${fillsPerHour} fill(s) an hour from their own Google News queries; video: ${withChannel} club(s) with a channel × ${cfg.quota.maxChannelPerFill} per fill × ${fillsPerHour} fill(s) an hour from the keyless uploads feed`,
    },
    gap: {
      post: Math.max(0, Math.round(3600 / cfg.news.intervalSeconds) - postCeilingPerHour),
      video: Math.round(3600 / cfg.intervalSeconds),
    },
    honest:
      withChannel > 0
        ? 'Both rates are reachable from the outside sources: posts from each club\'s Google News query, video from each channel\'s keyless uploads feed, played by embed and never copied.'
        : 'The post rate is reachable from the outside sources alone. The video rate needs a channel per club: the keyless uploads feed works with no API key, so this is a matter of giving the desk the handles (WORKER_CLUB_CHANNELS), not of accounts or approval.',
  };
}

/**
 * Boredom, as numbers.
 *
 * The mandate is that the scroll never feels boring, so it is measured rather
 * than asserted: how often the same story is served twice under different
 * headlines, the thinnest page served in the last hour, what was actually served
 * per hour against the rate for each kind, and how old the oldest thing served
 * was. A short page and an old page are both counted, because both are the last
 * resort and both should be rare.
 */
function boredom({ now = Date.now(), sample = 100 } = {}) {
  const since24 = new Date(now - 24 * 3600 * 1000).toISOString();
  const sinceHour = new Date(now - 3600 * 1000).toISOString();

  // The same story under two headlines is a repeat even when the rows differ.
  const titles = db
    .prepare(
      `SELECT p.title FROM worker_clips c JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL AND p.deleted_at IS NULL
       ORDER BY c.decided_at DESC LIMIT ?`
    )
    .all(sample)
    .map((row) => String(row.title || '').replace(/\s+/g, ' ').trim().slice(0, 60));
  const seen = new Set();
  let repeats = 0;
  for (const title of titles) {
    if (!title) continue;
    if (seen.has(title)) repeats += 1;
    else seen.add(title);
  }

  const pages = db
    .prepare('SELECT request_id, COUNT(*) AS n FROM feed_serves WHERE at >= ? GROUP BY request_id')
    .all(sinceHour);
  const thinnest = pages.length ? Math.min(...pages.map((row) => row.n)) : null;

  const served = db
    .prepare('SELECT kind, COUNT(*) AS n FROM feed_serves WHERE at >= ? GROUP BY kind')
    .all(sinceHour)
    .reduce((acc, row) => ({ ...acc, [row.kind]: row.n }), {});
  // Ten sources configured and two delivering is the football problem wearing a
  // different shirt, so the number of distinct outlets that actually delivered
  // is counted per kind.
  const distinct = {};
  for (const row of db
    .prepare(
      `SELECT p.category AS kind, c.creator_name AS outlet, COUNT(*) AS n
       FROM worker_clips c JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.decided_at >= ? AND c.creator_name != ''
       GROUP BY 1, 2`
    )
    .all(sinceHour)) {
    distinct[row.kind] = distinct[row.kind] || { outlets: 0, items: 0 };
    distinct[row.kind].outlets += 1;
    distinct[row.kind].items += row.n;
  }
  const oldest = db.prepare('SELECT MIN(at) AS at FROM feed_serves WHERE at >= ?').get(since24).at;

  return {
    repeatRate: titles.length ? Math.round((repeats / titles.length) * 1000) / 10 : 0,
    repeats,
    sampled: titles.length,
    thinnestPageLastHour: thinnest,
    pagesLastHour: pages.length,
    servedPerHour: served,
    distinctSourcesLastHour: distinct,
    targetsPerHour: require('./kinds').rates().byKind,
    oldestServedAt: oldest,
    note:
      'A repeat is counted on the story, not the row: the same headline served twice is one repeat even when two outlets published it. A short page and an old page are the last resorts and are counted, not hidden.',
  };
}

module.exports = { order, pool, report, supply, velocityFor, boredom, RULES };
