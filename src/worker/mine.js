'use strict';

/**
 * Names out of the content.
 *
 * The desk's video supply is short because the channel list is short, and the
 * channel list is short because somebody wrote it by hand. This reads the names
 * the ingested items already carry - clubs, players, presenters, shows, series,
 * places - and keeps the ones that turn up in more than one item. Those are
 * candidate subjects, and a subject with a channel is a source.
 *
 * Nothing here resolves a channel. It collects the names and prints them, so
 * the next step has a list to test rather than a guess to defend.
 */

const db = require('../db');

// Arabic function words and news furniture. A name that is mostly these is not
// a subject; it is a sentence.
const STOP = new Set(
  (
    'في من على إلى الى عن مع هذا هذه ذلك تلك التي الذي الذين ما لا لم لن قد كان كانت يكون ' +
    'هو هي هم نحن أنا انت أن ان أو او ثم بعد قبل بين حتى كل بعض غير حيث كما لكن و يا ' +
    'اليوم أمس غدا الآن الان جديد جديدة عاجل عاجلة تفاصيل بالفيديو فيديو صور مباشر بث ' +
    'الأولى الثانية الثالثة الرابع الخامس عام سنة شهر يوم ساعة ساعات دقيقة دقائق ' +
    'مصر العربية السعودية الإمارات قطر الكويت البحرين عمان الأردن لبنان سوريا العراق ' +
    'السودان اليمن ليبيا تونس الجزائر المغرب فلسطين غزة القدس رام الله ' +
    'قال قالت أعلن أعلنت كشف كشفت نشر نشرت أوضح أوضحت أكد أكدت ' +
    'وزير وزارة رئيس حكومة مجلس الدولة البلاد البلاد المنطقة محافظة مدينة قرية ' +
    'مباراة مباريات فريق المنتخب الدوري كأس هدف أهداف لاعب مدرب نادي ' +
    'news breaking update report video watch live today egypt arab world the and for with from this that'
  ).split(/\s+/)
);

const MIN_NAME_LENGTH = 3;
const MAX_NAME_LENGTH = 40;

function ensureTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channel_candidates (
      name        TEXT PRIMARY KEY,
      kind        TEXT NOT NULL DEFAULT '',
      hits        INTEGER NOT NULL DEFAULT 0,
      first_at    TEXT NOT NULL,
      last_at     TEXT NOT NULL,
      state       TEXT NOT NULL DEFAULT 'pending',
      detail      TEXT NOT NULL DEFAULT ''
    )
  `);
}

/** Arabic and Latin words, in order, with punctuation and diacritics removed. */
function words(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/[^\u0621-\u064A\u0660-\u0669A-Za-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function isName(word) {
  if (word.length < MIN_NAME_LENGTH || word.length > MAX_NAME_LENGTH) return false;
  if (STOP.has(word) || STOP.has(word.toLowerCase())) return false;
  if (/^\d+$/.test(word)) return false;
  return true;
}

/**
 * Candidate names from recent published items. A name has to appear in more
 * than one item: once is a story, twice is a subject.
 */
function harvest({ limit = 300, now = Date.now() } = {}) {
  ensureTable();
  const rows = db
    .prepare(
      `SELECT p.category AS kind, p.title AS title, w.title AS clip_title, w.creator_name AS creator
         FROM worker_clips w
         JOIN posts p ON p.id = w.post_id
        WHERE w.decision = 'published'
        ORDER BY w.decided_at DESC
        LIMIT ?`
    )
    .all(limit);

  // A word is not a subject. Names are phrases: two or three words, no
  // function word inside, the way an item writes a person, a show or a place.
  const seen = new Map();
  for (const row of rows) {
    const kind = row.kind || '';
    // A byline or a quoted reporter is a subject with a name, and reporters
    // appear in every kind's items - news, arts, football alike - so the
    // creator name is harvested alongside the text, tagged as journalism.
    const byline = String(row.creator || '').trim();
    if (byline) {
      const words2 = words(byline).filter(isName);
      const name = words2.slice(0, 3).join(' ');
      if (name && words2.length) {
        const entry = seen.get(name) || { kind: 'journalism', hits: 0 };
        entry.hits += 1;
        seen.set(name, entry);
      }
    }
    const text = `${row.clip_title || ''} ${row.title || ''}`;
    const list = words(text);
    const unique = new Set();
    for (let i = 0; i < list.length; i += 1) {
      if (!isName(list[i])) continue;
      unique.add(list[i]);
      for (const size of [2, 3]) {
        const slice = list.slice(i, i + size);
        if (slice.length < size) continue;
        if (!slice.every(isName)) continue;
        unique.add(slice.join(' '));
      }
    }
    for (const name of unique) {
      const entry = seen.get(name) || { kind, hits: 0 };
      entry.hits += 1;
      seen.set(name, entry);
    }
  }

  const at = new Date(now).toISOString();
  const insert = db.prepare(
    `INSERT INTO channel_candidates (name, kind, hits, first_at, last_at, state)
     VALUES (?, ?, ?, ?, ?, 'pending')
     ON CONFLICT(name) DO UPDATE SET hits = hits + excluded.hits, last_at = excluded.last_at,
       kind = CASE WHEN channel_candidates.kind = '' THEN excluded.kind ELSE channel_candidates.kind END`
  );

  let kept = 0;
  const names = [];
  for (const [word, entry] of seen) {
    if (entry.hits < 2) continue;
    insert.run(word, entry.kind, entry.hits, at, at);
    kept += 1;
    names.push({ name: word, hits: entry.hits, kind: entry.kind });
  }
  names.sort((a, b) => b.hits - a.hits);
  return { read: rows.length, considered: seen.size, kept, names: names.slice(0, 40) };
}

/** What the harvest has collected, so the climb is a printed number. */
function report() {
  ensureTable();
  const totals = db.prepare('SELECT state, COUNT(*) AS n FROM channel_candidates GROUP BY state').all();
  const top = db
    .prepare("SELECT name, kind, hits FROM channel_candidates WHERE state = 'pending' ORDER BY hits DESC LIMIT 20")
    .all();
  return { totals, top };
}

module.exports = { harvest, report, resolveCandidates, searchChannel, channelFeed, classifyTitle, tokens, normalise, words, isName };

/**
 * Resolve candidate names to channels, a few at a time.
 *
 * Search is a page, not a feed, so this is the one place the desk reads HTML:
 * the channel has to be found before its feed can be read. Every accepted
 * channel is then proven the usual way - its Atom feed answers, it has recent
 * uploads, and its own title matches the name it was found under.
 */
// Words that are channel furniture rather than a subject: a channel literally
// called "Official" or "TV" passes a phrase test and means nothing.
const GENERIC_NAMES = new Set([
  'official', 'channel', 'tv', 'hd', 'live', 'news', 'video', 'music',
  'قناه', 'قناة', 'تلفزيون', 'بث', 'مباشر', 'اخبار', 'أخبار', 'فيديو', 'الرئيس',
]);

const KIND_OF = new Set([
  'news', 'comedy', 'art', 'celebrity', 'culture', 'religion', 'cartoon',
  'horror', 'mystery', 'short_film', 'long_film',
]);

const SEARCH_BASE = (process.env.WORKER_YOUTUBE_HANDLE_BASE || 'https://www.youtube.com').replace(/\/$/, '');
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A name is a phrase, not a substring. A title can be the name itself, the name
// behind a generic word that names the kind of channel it is (نادي الهلال),
// or start with the name and go on (الترجي الرياضي التونسي في القلب). A name
// buried inside another phrase - أميرة ريال مدريد - is a different thing that
// happens to contain the word.
const GENERIC_PREFIX = new Set([
  'نادي', 'قناه', 'قناة', 'تلفزيون', 'شبكه', 'شبكة', 'راديو', 'اذاعه', 'مؤسسه', 'مؤسسة',
  'official', 'club', 'tv', 'channel', 'the',
]);

function tokens(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .split(/[^\u0621-\u064A\u0660-\u0669A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/**
 * @returns {'official'|'creator'|null} official when the channel is the name
 * itself (or the name behind a generic channel word), creator when it leads
 * with the name but carries more, null when the name is not the subject.
 */
function classifyTitle(title, name) {
  const t = tokens(title);
  const n = tokens(name);
  if (!t.length || !n.length) return null;
  const same = (at) => n.every((word, index) => t[at + index] === word);
  if (same(0) && t.length === n.length) return 'official';
  if (GENERIC_PREFIX.has(t[0]) && same(1)) return 'official';
  if (same(0)) return 'creator';
  return null;
}

function normalise(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\u0621-\u064A\u0660-\u0669A-Za-z0-9]/g, '')
    .toLowerCase();
}

/** The first channel a search returns, with the title YouTube gives it. */
async function searchChannel(name) {
  const url = `${SEARCH_BASE}/results?search_query=${encodeURIComponent(name)}&sp=EgIQAg%253D%253D`;
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) return { ok: false, reason: `search_${response.status}` };
  const html = await response.text();
  const id = /"channelId":"(UC[A-Za-z0-9_-]{22})"/.exec(html);
  if (!id) return { ok: false, reason: 'no_channel_in_search' };
  const title = /"channelMetadataRenderer":\{"title":"([^"]+)"/.exec(html);
  return { ok: true, channelId: id[1], title: title ? title[1] : '' };
}

async function channelFeed(channelId) {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) return { ok: false, status: response.status };
  const xml = await response.text();
  const published = [...xml.matchAll(/<published>([^<]+)<\/published>/g)]
    .map((match) => new Date(match[1]).getTime())
    .filter(Number.isFinite);
  // The feed names the channel itself, which is a title test that does not
  // depend on the search page's markup.
  const title = /<title>([^<]+)<\/title>/.exec(xml);
  return { ok: published.length >= 3, items: published, title: title ? title[1].trim() : '' };
}

/**
 * @returns {{attempted:number, accepted:number, rejected:number, added:object[], uploadsPerHour:number}}
 */
async function resolveCandidates({ budget = 10, now = Date.now(), pauseMs = 800 } = {}) {
  ensureTable();
  const pending = db
    .prepare("SELECT name, kind, hits FROM channel_candidates WHERE state = 'pending' ORDER BY hits DESC LIMIT ?")
    .all(budget);
  const summary = { attempted: 0, accepted: 0, rejected: 0, added: [], uploadsPerHour: 0 };
  const stamp = new Date(now).toISOString();

  for (const candidate of pending) {
    summary.attempted += 1;
    const mark = (state, detail) =>
      db.prepare('UPDATE channel_candidates SET state = ?, detail = ?, last_at = ? WHERE name = ?').run(state, detail, stamp, candidate.name);
    if (GENERIC_NAMES.has(tokens(candidate.name).join(' ')) || (tokens(candidate.name).length === 1 && GENERIC_NAMES.has(tokens(candidate.name)[0]))) {
      summary.rejected += 1;
      mark('rejected', 'generic_name: a channel word, not a subject');
      continue;
    }
    try {
      const found = await searchChannel(candidate.name);
      if (!found.ok) {
        summary.rejected += 1;
        mark('rejected', found.reason);
        await sleep(pauseMs);
        continue;
      }
      const feed = await channelFeed(found.channelId);
      if (!feed.ok) {
        // A 5xx is the platform throttling us, not a verdict on the channel.
        // Marking it rejected would burn a good candidate for a temporary
        // failure, so it stays pending and waits for the next cycle.
        const transient = Number(feed.status) >= 500;
        if (transient) {
          summary.deferred = (summary.deferred || 0) + 1;
          mark('pending', `retry_feed_${feed.status}`);
          await sleep(pauseMs * 4);
          continue;
        }
        summary.rejected += 1;
        mark('rejected', `feed_${feed.status || 'empty'}`);
        await sleep(pauseMs);
        continue;
      }
      // The title test: a channel found under a name is only that name's
      // channel when its own title carries the name. The feed's title is
      // preferred because it comes from the channel, not from a search page.
      const channelTitle = feed.title || found.title || '';
      const standing = channelTitle ? classifyTitle(channelTitle, candidate.name) : null;
      if (!standing) {
        summary.rejected += 1;
        mark('rejected', channelTitle ? `title_not_subject: ${channelTitle}` : 'no_title');
        await sleep(pauseMs);
        continue;
      }
      // Re-finding a channel the desk already holds costs a request and teaches
      // nothing. Say so and move on.
      const held = db.prepare('SELECT kind, label FROM kind_sources WHERE channel_id = ?').get(found.channelId);
      if (held) {
        mark('already_held', `already in ${held.kind} as ${held.label}`);
        summary.alreadyHeld = (summary.alreadyHeld || 0) + 1;
        await sleep(pauseMs);
        continue;
      }
      // A channel that answered and has published nothing for a fortnight is
      // dormant, which is a different thing from working: the podcast lesson.
      const freshest = feed.items.length ? Math.max(...feed.items) : 0;
      if (!freshest || now - freshest > 14 * 24 * 3600 * 1000) {
        summary.rejected += 1;
        mark('rejected', 'dormant: nothing in 14 days');
        await sleep(pauseMs);
        continue;
      }
      const kind = KIND_OF.has(candidate.kind) ? candidate.kind : 'news';
      db.prepare(
        `INSERT OR REPLACE INTO kind_sources (kind, ref, label, channel_id, channel_title, state, detail, last_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'accepted', ?, ?, ?)`
      ).run(kind, found.channelId, candidate.name, found.channelId, channelTitle, `mined:${standing}`, stamp, stamp);
      const perHour = feed.items.filter((time) => now - time < 3600e3).length;
      summary.accepted += 1;
      summary.uploadsPerHour += perHour;
      summary.added.push({ name: candidate.name, kind, channelId: found.channelId, title: channelTitle, standing, uploadsLastHour: perHour });
      mark('accepted', `channel ${found.channelId}`);
    } catch (error) {
      summary.rejected += 1;
      mark('rejected', String(error && error.message).slice(0, 120));
    }
    await sleep(pauseMs);
  }
  return summary;
}
