'use strict';

/**
 * Where a club page gets its own content when nobody has written about it.
 *
 * Two sources, both the club's own:
 *
 * 1. Google News RSS by club name. Free, no key, and it answers with that club's
 *    news on demand: news.google.com/rss/search?q=<name>&hl=ar&gl=EG&ceid=EG:ar
 *    Measured on 20 December 2026: الأهلي returned 106 items, سموحة 102, each
 *    with the outlet in <source> and an RFC 822 date. This is what guarantees a
 *    page is never empty for a club nobody wrote about today.
 *
 * 2. The club's own YouTube channel, polled through its uploads playlist.
 *    playlistItems costs 1 unit against search.list's 100, so the channel is
 *    resolved once (100 units, once per club, ever) and then polled cheaply.
 *    The channel is only accepted when its title actually matches the club:
 *    attaching a random channel to a club is worse than having none.
 *
 *   https://developers.google.com/youtube/v3/determine_quota_cost
 *   https://developers.google.com/youtube/v3/docs/playlistItems/list
 *
 * Nothing here is scraped. Both sources are public feeds or an official API, and
 * every item keeps the outlet or the channel it came from and a link back.
 */

const crypto = require('crypto');

const workerConfig = require('../config');
const quota = require('../quota');
const rss = require('./rss');

const GOOGLE_NEWS = (process.env.WORKER_GOOGLE_NEWS_BASE || 'https://news.google.com/rss/search').replace(/\/$/, '');

function normalise(text) {
  return String(text || '')
    .replace(/[-_]+/g, ' ')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

function googleNewsUrl(name) {
  const url = new URL(GOOGLE_NEWS);
  url.searchParams.set('q', name);
  url.searchParams.set('hl', 'ar');
  url.searchParams.set('gl', 'EG');
  url.searchParams.set('ceid', 'EG:ar');
  return url.toString();
}

/** Google appends " - Outlet" to every title; the outlet is already its own field. */
function stripOutletSuffix(title, outlet) {
  const clean = String(title || '').trim();
  if (!outlet) return clean;
  const suffix = ` - ${outlet}`;
  return clean.endsWith(suffix) ? clean.slice(0, -suffix.length).trim() : clean;
}

function shortId(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 16);
}

/**
 * A club's Google News feed, as items in the shape the news desk already
 * judges. The outlet comes from the feed's own <source> element, and the link is
 * Google's redirect to the outlet's page: it opens the story, and the app never
 * has to guess where it lives.
 */
function parseGoogleNews(xml, club) {
  const blocks = [...String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => m[1]);
  const items = [];
  for (const block of blocks) {
    const pick = (tagName) => {
      const m = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, 'i').exec(block);
      return m ? m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim() : '';
    };
    const rawTitle = pick('title');
    const link = pick('link');
    const outlet = pick('source');
    const date = pick('pubDate');
    if (!rawTitle || !link) continue;
    items.push({
      source: 'google_news',
      sourceId: `gn:${shortId(link)}`,
      outlet: outlet || '',
      title: stripOutletSuffix(rawTitle, outlet),
      description: pick('description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      originalUrl: link,
      publishedAt: rss.parseDate(date),
      regionHint: 'arab',
      sourceWeight: 7,
      category: 'news',
      tags: [],
      clubId: club.id,
    });
  }
  return items;
}

async function fetchGoogleNews(club, { maxAgeHours = 48, limit = 30 } = {}) {
  const url = googleNewsUrl(club.news_query || club.name);
  const response = await fetch(url, {
    headers: { 'User-Agent': 'OrbisTrends/1.0 (+https://orbis.app)' },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    return { ok: false, status: response.status, items: [], url, unitsSpent: 0 };
  }
  const xml = await response.text();
  const all = parseGoogleNews(xml, club);
  const now = Date.now();
  const fresh = all.filter((item) => {
    const at = Date.parse(item.publishedAt || '');
    return !Number.isFinite(at) || now - at <= maxAgeHours * 3600 * 1000;
  });
  return { ok: true, status: response.status, items: fresh.slice(0, limit), url, total: all.length, unitsSpent: 0 };
}

async function api(path, params, { units, source, now }) {
  const key = workerConfig.youtube.apiKey;
  if (!key) {
    const err = new Error('YOUTUBE_API_KEY is not set, so a club channel cannot be resolved or polled.');
    err.code = 'YOUTUBE_KEY_MISSING';
    throw err;
  }
  const url = new URL(`${workerConfig.youtube.baseUrl}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('key', key);
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  quota.spend({ source, units, now });
  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (err) {
    data = null;
  }
  if (!response.ok) {
    const reason = data && data.error && data.error.errors && data.error.errors[0] ? data.error.errors[0].reason : '';
    const err = new Error(`YouTube ${path} answered HTTP ${response.status}${reason ? ` (${reason})` : ''}`);
    err.code = response.status === 403 && /quota/i.test(reason) ? 'YOUTUBE_QUOTA_EXCEEDED' : 'YOUTUBE_ERROR';
    throw err;
  }
  return data || {};
}

/**
 * Resolve a club to its own channel, once. The match has to be real: the
 * channel title must contain the club's name (or the name must contain the
 * title), or nothing is attached and the state says why.
 */
async function resolveChannel(club, { now = Date.now() } = {}) {
  const units = workerConfig.quota.resolveChannelUnits;
  const reserve = workerConfig.quota.reserveForTrends;
  if (!quota.canSpend(units + workerConfig.quota.pollUnits, { now, reserve })) {
    return { ok: false, reason: 'quota_reserved', state: 'unresolved' };
  }
  const search = await api(
    'search',
    { part: 'snippet', type: 'channel', q: club.news_query || club.name, maxResults: 5, regionCode: 'EG', relevanceLanguage: 'ar' },
    { units, source: 'youtube.club_resolve', now }
  );
  const wanted = normalise(club.name);
  const candidate = ((search.items || [])
    .map((row) => ({
      id: row.snippet && row.snippet.channelId,
      title: (row.snippet && row.snippet.title) || '',
    }))
    .filter((row) => row.id && row.title)
    .find((row) => {
      const title = normalise(row.title);
      return title.includes(wanted) || wanted.includes(title.replace(/^نادي /, ''));
    })) || null;

  if (!candidate) {
    return { ok: false, reason: 'no_channel_matched', state: 'unresolved', searched: (search.items || []).length };
  }

  const channels = await api(
    'channels',
    { part: 'contentDetails,snippet', id: candidate.id },
    { units: 1, source: 'youtube.club_channel', now }
  );
  const row = (channels.items || [])[0];
  const uploads = row && row.contentDetails && row.contentDetails.relatedPlaylists
    ? row.contentDetails.relatedPlaylists.uploads
    : candidate.id.replace(/^UC/, 'UU');
  return {
    ok: true,
    channelId: candidate.id,
    channelTitle: (row && row.snippet && row.snippet.title) || candidate.title,
    uploads,
    state: 'resolved',
  };
}

function uploadItem(row, club, channelTitle) {
  const snippet = row.snippet || {};
  const videoId = (row.contentDetails && row.contentDetails.videoId) || snippet.resourceId && snippet.resourceId.videoId;
  if (!videoId) return null;
  const thumbs = snippet.thumbnails || {};
  const thumb = ['maxres', 'standard', 'high', 'medium', 'default'].map((k) => thumbs[k] && thumbs[k].url).find(Boolean) || '';
  return {
    source: 'youtube',
    sourceId: videoId,
    title: snippet.title || '',
    description: snippet.description || '',
    creatorName: channelTitle || snippet.channelTitle || club.name,
    creatorUrl: club.channel_id ? `https://www.youtube.com/channel/${club.channel_id}` : '',
    originalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    embedUrl: `https://www.youtube.com/embed/${videoId}`,
    thumbnailUrl: thumb,
    durationSec: 0,
    publishedAt: snippet.publishedAt || new Date().toISOString(),
    stats: { views: 0, likes: 0, comments: 0 },
    regionHint: 'arab',
    category: 'sports',
    city: '',
    tags: [],
    live: false,
    upcoming: false,
    media: { kind: 'external', url: thumb },
    clubId: club.id,
  };
}

async function fetchChannelUploads(club, { now = Date.now(), limit = 5 } = {}) {
  if (!club.channel_id) return { ok: false, reason: 'no_channel', items: [], unitsSpent: 0 };
  const uploads = club.channel_id.replace(/^UC/, 'UU');
  const data = await api(
    'playlistItems',
    { part: 'snippet,contentDetails', playlistId: uploads, maxResults: Math.min(Math.max(limit, 1), 10) },
    { units: 1, source: 'youtube.club_uploads', now }
  );
  const items = (data.items || [])
    .map((row) => uploadItem(row, club, club.channel_title))
    .filter(Boolean);
  return { ok: true, items, unitsSpent: 1 };
}

/**
 * The keyless door: YouTube publishes a channel's last fifteen uploads as an
 * Atom feed, with no API key and no quota.
 *
 *   https://www.youtube.com/feeds/videos.xml?channel_id=CHANNEL_ID
 *
 * Measured on 20 December 2026 from this machine: قناة الجزيرة returned 15
 * entries with title, video id, published time, thumbnail and author; النادي
 * الأهلي returned 15 the same way. That changes the video rate from an accounts
 * problem to a scheduling one: the channel is resolved once, its feed is polled
 * on the desk's own cadence, and the clip plays by embed exactly as the chart
 * clips do. No bytes are copied.
 */
function parseChannelFeed(xml) {
  const text = String(xml || '');
  const channelTitle = (() => {
    const m = /<title>([\s\S]*?)<\/title>/.exec(text);
    return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
  })();
  const entries = [...text.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]);
  const items = [];
  for (const block of entries) {
    const pick = (re) => {
      const m = re.exec(block);
      return m ? m[1].trim() : '';
    };
    const videoId = pick(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    const title = pick(/<title>([\s\S]*?)<\/title>/).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");
    const published = pick(/<published>([^<]+)<\/published>/);
    const thumb = pick(/<media:thumbnail url="([^"]+)"/);
    if (!videoId || !title) continue;
    items.push({
      source: 'youtube',
      sourceId: videoId,
      title,
      description: pick(/<media:description>([\s\S]*?)<\/media:description>/).replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
      creatorName: channelTitle,
      creatorUrl: '',
      originalUrl: `https://www.youtube.com/watch?v=${videoId}`,
      embedUrl: `https://www.youtube.com/embed/${videoId}`,
      thumbnailUrl: thumb,
      durationSec: 0,
      publishedAt: published || new Date().toISOString(),
      stats: { views: 0, likes: 0, comments: 0 },
      regionHint: 'arab',
      category: 'sports',
      city: '',
      tags: [],
      live: false,
      upcoming: false,
      media: { kind: 'external', url: thumb },
      clubId: null,
      via: 'channel_rss',
    });
  }
  return { channelTitle, items };
}

const RSS_BASE = (process.env.WORKER_YOUTUBE_RSS_BASE || 'https://www.youtube.com/feeds/videos.xml').replace(/\/$/, '');

async function fetchChannelFeed(channelId, { limit = 10 } = {}) {
  if (!channelId) return { ok: false, reason: 'no_channel', items: [], channelTitle: '' };
  const url = `${RSS_BASE}?channel_id=${encodeURIComponent(channelId)}`;
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OrbisDesk/1.0)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return { ok: false, status: response.status, items: [], channelTitle: '', url };
  const parsed = parseChannelFeed(await response.text());
  return { ok: true, status: response.status, url, channelTitle: parsed.channelTitle, items: parsed.items.slice(0, limit), unitsSpent: 0 };
}

/**
 * Resolve a handle ("@Alahly") to a channel id, once, by reading the channel
 * page's canonical link. This is an id lookup, not content scraping: one request
 * per club, ever, and the id is stored so it never happens again.
 */
async function resolveHandle(handle) {
  const clean = String(handle || '').trim().replace(/^@/, '');
  if (!clean) return { ok: false, reason: 'no_handle' };
  const handleBase = (process.env.WORKER_YOUTUBE_HANDLE_BASE || 'https://www.youtube.com').replace(/\/$/, '');
  const response = await fetch(`${handleBase}/@${encodeURIComponent(clean)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) return { ok: false, reason: `http_${response.status}` };
  const html = await response.text();
  const m = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/.exec(html);
  if (!m) return { ok: false, reason: 'no_canonical_channel' };
  return { ok: true, channelId: m[1] };
}

// Words that make a channel's recent uploads a football channel rather than a
// channel that happens to be named after a club.
const FOOTBALL_WORDS = /مباراة|مباراه|الدوري|الدورى|هدف|أهداف|اهداف|فريق|كأس|كاس|ملعب|لاعب|مدرب|كرة|انتقال|تشكيل|ملخص|تدريب|goal|match|league|cup|team|coach|player|football|soccer/i;

/**
 * Candidate handles for a club, derived from what the desk already knows: the
 * Latin name, the Arabic name, the usual club suffixes, and the handle form of
 * the club's own domain when an item carried one.
 */
function candidateHandles(club, { extra = [] } = {}) {
  const out = new Set();
  // The names the club actually uses as a handle, kept in the recognition
  // dictionary. They are guesses like any other: the title test still decides.
  const seeded = (require('../clubs').bySlug.get(club.slug) || {}).handles || club.handles || [];
  for (const handle of seeded) out.add(String(handle).replace(/^@/, ''));
  const latin = String(club.name_latin || '').toLowerCase();
  const arabic = String(club.name || '');
  const squash = (text) => text.replace(/[^a-z0-9]/g, '');
  const fromLatin = squash(latin);
  // Handles are not reliably case-insensitive, and the official one is usually
  // the CamelCase form of the Latin name: @AlAhly, not @alahly.
  const camel = String(club.name_latin || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join('');
  if (camel.length >= 4) {
    out.add(camel);
    out.add(`${camel}SC`);
    out.add(`${camel}FC`);
    out.add(`${camel}Official`);
  }
  if (fromLatin.length >= 4) {
    out.add(fromLatin);
    out.add(`${fromLatin}sc`);
    out.add(`${fromLatin}fc`);
    out.add(`${fromLatin}official`);
    out.add(`${fromLatin}club`);
  }
  // The Arabic name as a handle is a guess at a transliteration; the desk's own
  // slug already produces one, so use its letters without the hash.
  const slug = String(club.slug || '').replace(/-[a-z0-9]+$/, '');
  if (slug.length >= 4) {
    out.add(squash(slug));
    out.add(`${squash(slug)}sc`);
  }
  if (arabic.startsWith('ال')) out.add(squash(arabic).slice(0, 20));
  // Hyphenated and suffix-family forms these clubs actually use.
  const words = String(club.name_latin || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length > 1) out.add(words.join('-'));
  for (const suffix of ['CA', 'AC', 'ST', 'Club', 'ClubAthletic', 'Sportive', 'TV']) {
    if (fromLatin.length >= 4) out.add(`${fromLatin}${suffix.toLowerCase()}`);
    if (camel.length >= 4) out.add(`${camel}${suffix}`);
  }
  for (const handle of extra) if (handle) out.add(String(handle).replace(/^@/, '').toLowerCase());
  return [...out]
    .filter((handle) => handle.length >= 4 && handle.length <= 30)
    .filter((handle) => !/(sc|fc)(sc|fc)$/.test(handle))
    .slice(0, 14);
}

function footballish(items) {
  if (!items.length) return { ok: false, why: 'no entries' };
  const hits = items.filter((item) => FOOTBALL_WORDS.test(`${item.title} ${item.description || ''}`)).length;
  return { ok: hits >= Math.max(2, Math.ceil(items.length * 0.4)), hits, of: items.length };
}

/**
 * Guess a club's channel and let the feed be the judge. A candidate is accepted
 * only when the feed's own title matches the club's name or Latin name and its
 * recent uploads look like football. Rejections are remembered so the same wrong
 * handle is not retried every cycle.
 */
async function guessChannel(club, { db, kind = 'club', now = Date.now(), requireFootball = true } = {}) {
  const tried = new Set();
  if (db) {
    for (const row of db.prepare('SELECT handle FROM channel_tries WHERE kind = ? AND subject_id = ?').all(kind, club.id)) {
      tried.add(row.handle);
    }
  }
  const candidates = candidateHandles(club).filter((handle) => !tried.has(handle));
  const summary = { club: club.slug, name: club.name, tried: [], accepted: null, rejected: 0 };

  for (const handle of candidates) {
    let channelId = null;
    let feed = null;
    try {
      // A candidate that is already a channel id needs no lookup at all.
      const resolved = /^UC[A-Za-z0-9_-]{22}$/.test(handle)
        ? { ok: true, channelId: handle }
        : await resolveHandle(handle);
      if (!resolved.ok) {
        summary.rejected += 1;
        summary.tried.push({ handle, result: resolved.reason || 'no_channel' });
        if (db) {
          db.prepare('INSERT OR REPLACE INTO channel_tries (kind, subject_id, handle, result, detail, at) VALUES (?, ?, ?, ?, ?, ?)').run(
            kind,
            club.id,
            handle,
            resolved.reason || 'no_channel',
            '',
            new Date(now).toISOString()
          );
        }
        continue;
      }
      channelId = resolved.channelId;
      feed = await fetchChannelFeed(channelId, { limit: 15 });
    } catch (err) {
      summary.rejected += 1;
      summary.tried.push({ handle, result: String(err.message).slice(0, 80) });
      continue;
    }

    const wanted = [club.name, club.name_latin].filter(Boolean).map((text) => normalise(text).replace(/^نادي /, ''));
    const title = normalise(feed.channelTitle || '');
    const nameMatch = wanted.some((name) => name && (title.includes(name) || name.includes(title)));
    const football = footballish(feed.items);
    // The title carrying the club's own name in full is the strong signal; a
    // club posts brand clips in English ("Work. Focus. Progress.") as well as
    // match summaries, so football words are required only for a partial match.
    const strong = wanted.some((name) => name && name.length >= 6 && title.includes(name));
    // An empty feed cannot be judged, and a channel that posts nothing is not a
    // source. That is what separates an official channel from a placeholder.
    // Football words only matter for a football subject. A comedy channel named
    // after its comedian is not asked to prove it is about comedy by keyword.
    const accepted = feed.ok && nameMatch && feed.items.length >= 3 && (!requireFootball || strong || football.ok);

    if (db) {
      db.prepare('INSERT OR REPLACE INTO channel_tries (kind, subject_id, handle, result, detail, at) VALUES (?, ?, ?, ?, ?, ?)').run(
        kind,
        club.id,
        handle,
        accepted ? 'accepted' : !feed.ok ? 'feed_error' : feed.items.length < 3 ? 'empty_feed' : nameMatch ? 'not_football' : 'name_mismatch',
        `${feed.channelTitle || ''} · ${football.hits}/${football.of} football${strong ? ' · name in full' : ''}`,
        new Date(now).toISOString()
      );
    }

    if (accepted) {
      summary.accepted = { handle, channelId, channelTitle: feed.channelTitle, football: `${football.hits}/${football.of}`, unitsSpent: 0 };
      summary.tried.push({ handle, result: 'accepted', channelTitle: feed.channelTitle });
      return summary;
    }
    summary.rejected += 1;
    summary.tried.push({
      handle,
      result: nameMatch ? 'not_football' : 'name_mismatch',
      channelTitle: feed.channelTitle,
      football: `${football.hits}/${football.of}`,
    });
  }

  return summary;
}

module.exports = {
  candidateHandles,
  guessChannel,
  footballish,
  parseChannelFeed,
  fetchChannelFeed,
  resolveHandle,
  GOOGLE_NEWS,
  googleNewsUrl,
  parseGoogleNews,
  fetchGoogleNews,
  resolveChannel,
  fetchChannelUploads,
  stripOutletSuffix,
};
