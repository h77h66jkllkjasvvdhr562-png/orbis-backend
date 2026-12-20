'use strict';

/**
 * One page, for any subject.
 *
 * The order is fixed and it does not know what a club is: the subject's own
 * items newest first, then posts by real people that name it, then the rest of
 * what the desk has, and its own sources pulled when it is short. Every item
 * carries the label that says which of those it is, so the app can print it
 * without guessing.
 *
 * What a single request may pull is capped, because a category screen opens a
 * dozen subjects at once: each one fills a little on this visit and the rest on
 * the next, rather than making the screen wait for a dozen fetches.
 */

const db = require('../db');
const workerConfig = require('./config');
const subjects = require('./subjects');
const clubfeeds = require('./sources/clubfeeds');
const news = require('./news');
const log = require('./log');
const serialize = require('../utils/serialize');
const attribution = require('./attribution');

const PAGE = { target: 12, freshDays: 7, maxOwn: 8, maxUser: 3, maxSuggested: 4 };

const POST_COLUMNS = `p.id, p.user_id, p.content, p.media_url, p.media_type, p.kind, p.title, p.duration_sec,
  p.series_name, p.parent_id, p.quote_of, p.lat, p.lng, p.category, p.city, p.group_id,
  p.page_id, p.community_id, p.place_id, p.like_count, p.comment_count, p.created_at,
  p.updated_at, p.view_count,
  u.id AS author_id, u.username AS author_username, u.display_name AS author_display_name,
  u.avatar_url AS author_avatar_url, u.post_visibility AS post_visibility`;

function isFresh(stamp) {
  return Boolean(stamp) && Date.now() - Date.parse(stamp) <= PAGE.freshDays * 86400000;
}

function itemFor(row, role, note, at) {
  const post = serialize.post(row);
  const source = attribution.forPost(row.id);
  return { ...post, ...(source ? { source } : {}), subjectContext: { role, fresh: isFresh(at || row.created_at), note } };
}

function ownRows(subject, limit) {
  return db
    .prepare(
      `SELECT ${POST_COLUMNS}, s.at AS added_at
       FROM subject_items s JOIN posts p ON p.id = s.post_id JOIN users u ON u.id = p.user_id
       WHERE s.subject_id = ? AND p.deleted_at IS NULL
       ORDER BY s.at DESC, p.id DESC LIMIT ?`
    )
    .all(subject.id, limit);
}

function userRows(subject, { limit, exclude }) {
  const terms = subjects.aliasesOf(subject);
  if (!terms.length) return [];
  const bind = { limit: limit + exclude.size + 2 };
  const clauses = terms.map((term, i) => {
    bind[`t${i}`] = `%${term}%`;
    return `p.content LIKE @t${i}`;
  });
  return db
    .prepare(
      `SELECT ${POST_COLUMNS} FROM posts p JOIN users u ON u.id = p.user_id
       WHERE p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM worker_clips c WHERE c.post_id = p.id)
         AND (${clauses.join(' OR ')}) ORDER BY p.created_at DESC LIMIT @limit`
    )
    .all(bind)
    .filter((row) => !exclude.has(row.id))
    .slice(0, limit);
}

function suggestedRows(subject, { limit, exclude }) {
  const rows = db
    .prepare(
      `SELECT ${POST_COLUMNS}, c.decided_at AS decided_at
       FROM worker_clips c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = p.user_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL AND c.hidden = 0 AND p.deleted_at IS NULL
       ORDER BY c.decided_at DESC LIMIT @limit`
    )
    .all({ limit: limit + exclude.size + 4 });
  return rows.filter((row) => !exclude.has(row.id)).slice(0, limit);
}

/**
 * Pull the subject's own sources. Google News by its name, judged by the same
 * rules as the desk with the subject's own bar, capped per request.
 */
async function fill(subject, { now = Date.now(), cap = null } = {}) {
  const limit = cap === null ? workerConfig.quota.subjectFillPerRequest : cap;
  const summary = { subject: subject.slug, kind: subject.kind, fetched: 0, published: 0, refused: 0, decisions: [] };
  if (limit <= 0) return { ...summary, skipped: 'request_cap' };

  const last = subject.last_news_at ? Date.parse(subject.last_news_at) : 0;
  const dueAfter = workerConfig.quota.subjectNewsIntervalSeconds * 1000;
  if (now - last < dueAfter) return { ...summary, skipped: 'not_due' };

  let fetched;
  try {
    fetched = await clubfeeds.fetchGoogleNews(subject);
  } catch (err) {
    return { ...summary, error: String(err.message).slice(0, 200) };
  }
  summary.fetched = fetched.items.length;
  db.prepare('UPDATE subjects SET last_news_at = ? WHERE id = ?').run(new Date(now).toISOString(), subject.id);

  const ctx = {
    now,
    refusals: new Map(),
    published: new Map(),
    priors: require('./stats').allPriors(),
    interests: require('./interests').profile(),
    config: { ...workerConfig, minScore: workerConfig.quota.clubMinScore },
    maxAgeHours: workerConfig.quota.clubMaxAgeHours,
  };
  const { createPost } = require('../services/createPost');
  const youtubeAdapter = require('./sources/youtube');
  const publishModule = require('./publish');

  for (const item of fetched.items.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))) {
    if (summary.published >= limit) break;
    const decision = news.judgeNews(item, ctx);
    if (decision.decision === 'refuse') {
      summary.refused += 1;
      continue;
    }
    try {
      const result = news.publishNews(item, decision, createPost);
      subjects.recordItem(subject.id, result.postId, 'own', `from ${subject.name}'s own query`);
      summary.published += 1;
      summary.decisions.push({ title: item.title, postId: result.postId });
    } catch (err) {
      summary.refused += 1;
    }
  }

  // The subject's own channel, resolved by the same three tests the clubs use.
  const channelDue = !subject.channel_id || !subject.last_channel_at
    ? true
    : now - Date.parse(subject.last_channel_at) >= workerConfig.quota.clubPollIntervalSeconds * 1000;
  if (channelDue) {
    try {
      if (!subject.channel_id) {
        const guessed = await clubfeeds.guessChannel(subject, { db, kind: subject.kind, now, requireFootball: subject.kind === 'club' });
        summary.channelGuess = { tried: guessed.tried.length, rejected: guessed.rejected };
        if (guessed.accepted) {
          db.prepare("UPDATE subjects SET channel_id = ?, channel_title = ?, channel_state = 'resolved' WHERE id = ?").run(
            guessed.accepted.channelId,
            guessed.accepted.channelTitle,
            subject.id
          );
          subject = { ...subject, channel_id: guessed.accepted.channelId, channel_title: guessed.accepted.channelTitle };
        } else {
          db.prepare("UPDATE subjects SET channel_state = 'no_channel_guessed' WHERE id = ?").run(subject.id);
        }
      }
      if (subject.channel_id) {
        const uploads = await clubfeeds.fetchChannelFeed(subject.channel_id, { limit: 5 });
        summary.channel = { ok: uploads.ok, fetched: uploads.items.length, published: 0, title: uploads.channelTitle };
        for (const item of uploads.items.slice(0, workerConfig.quota.maxChannelPerFill)) {
          const decision = news.judgeNews(item, { ...ctx, video: true, config: { ...ctx.config, minScore: workerConfig.quota.clubVideoMinScore } });
          if (decision.decision === 'refuse') {
            summary.refused += 1;
            continue;
          }
          try {
            const result = publishModule.publishClip(item, decision, youtubeAdapter);
            subjects.recordItem(subject.id, result.postId, 'own', `from ${subject.name}'s own channel`);
            summary.published += 1;
            summary.channel.published += 1;
          } catch (err) {
            summary.refused += 1;
          }
        }
      }
      db.prepare('UPDATE subjects SET last_channel_at = ? WHERE id = ?').run(new Date(now).toISOString(), subject.id);
    } catch (err) {
      summary.channel = { ok: false, error: String(err.message).slice(0, 160) };
    }
  }

  if (summary.published) {
    log.record({
      kind: 'run',
      subjectId: `subject:${subject.slug}`,
      subjectTitle: subject.name,
      decision: 'published',
      reasonCode: 'subject_fill',
      reasonText: `${subject.name} (${subject.kind}): its own query returned ${summary.fetched} item(s), ${summary.published} published, ${summary.refused} refused. Capped at ${limit} per request so a screen of subjects does not wait on a dozen fetches.`,
      engine: 'rules',
      evidence: { job: 'subject_fill', kind: subject.kind, subject: subject.slug, fetched: summary.fetched },
    });
  }
  return summary;
}

async function page(subject, { limit = PAGE.target, fillPage = true, cap = null } = {}) {
  const want = Math.max(1, Math.min(Number(limit) || PAGE.target, PAGE.target));
  let own = ownRows(subject, Math.min(PAGE.maxOwn, want));
  let filled = null;

  if (fillPage && own.length < want) {
    filled = await fill(subject, { cap });
    if (filled.published) own = ownRows(subject, Math.min(PAGE.maxOwn, want));
  }

  const items = own.map((row) => itemFor(row, 'own', `from ${subject.name}`, row.added_at));
  const seen = new Set(items.map((item) => item.id));
  const counts = { own: items.length, user: 0, related: 0, suggested: 0 };

  if (items.length < want) {
    for (const row of userRows(subject, { limit: Math.min(PAGE.maxUser, want - items.length), exclude: seen })) {
      items.push(itemFor(row, 'user', 'a user in the app wrote about it'));
      seen.add(row.id);
      counts.user += 1;
    }
  }
  if (items.length < want) {
    for (const row of suggestedRows(subject, { limit: Math.min(PAGE.maxSuggested, want - items.length), exclude: seen })) {
      items.push(itemFor(row, 'suggested', `suggested ${subject.kind === 'news_section' ? 'news' : 'content'}`, row.decided_at));
      counts.suggested += 1;
    }
  }

  return {
    subject: {
      id: subject.id,
      slug: subject.slug,
      kind: subject.kind,
      name: subject.name,
      nameLatin: subject.name_latin,
      bar: subjects.barFor(subject.kind),
      sources: {
        news: { query: subject.news_query || subject.name, url: clubfeeds.googleNewsUrl(subject.news_query || subject.name), lastFetchedAt: subject.last_news_at || null },
        channel: { state: subject.channel_state, channelId: subject.channel_id || '', title: subject.channel_title || '', lastFetchedAt: subject.last_channel_at || null },
      },
    },
    items,
    page: { ...counts, total: items.length, wanted: want, shortfall: items.length < want },
    filled,
  };
}

module.exports = { page, fill, PAGE };
