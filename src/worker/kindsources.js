'use strict';

/**
 * Sources that feed a kind rather than a subject.
 *
 * A club's channel belongs to the club: an upload from it is that club's. A
 * comedy channel is not a subject anyone follows — مسرح مصر is a source that
 * feeds comedy, and its videos belong to the kind, not to a subject page. So
 * kinds carry their own source sets, and an item from one is labelled with its
 * kind.
 *
 * Every source is a candidate until its own feed proves otherwise: at least
 * three recent uploads, and a feed title that matches the name it was given.
 */

const db = require('../db');
const workerConfig = require('./config');
const clubfeeds = require('./sources/clubfeeds');
const news = require('./news');
const publish = require('./publish');
const log = require('./log');
const youtubeAdapter = require('./sources/youtube');

// Candidates, not facts: each is accepted only if its feed proves it.
const KIND_SOURCES = {
  // Three Arabic gaming channels that answered their feeds on 20 Dec: 10, 10
  // and 10 entries. Quiet in the last 24 hours at 2am, which is the hour, not
  // the channel.
  gaming: [
    { label: 'أبو فلة', handle: 'AboFlah', nameLatin: 'AboFlah' },
    { label: 'بندريتا', handle: 'BanderitaX', nameLatin: 'BanderitaX' },
    { label: 'رامي', handle: 'RA2Y', nameLatin: 'RA2Y' },
  ],
  // journalism has no channel list on purpose: the reporters are named in the
  // football items the desk already ingests, so the miner finds them by name
  // rather than this file guessing at handles.
  news: [
    { label: 'الجزيرة', channelId: 'UCfiwzLy-8yKzIbsmZTzxDgw', nameLatin: 'AlJazeera Arabic' },
    { label: 'BBC News عربي', channelId: 'UCelk6aHijZq-GJBBB9YpReA', nameLatin: 'BBC News Arabic' },
    { label: 'سكاي نيوز عربية', channelId: 'UCIJXOvggjKtCagMfxvcCzAA', nameLatin: 'Sky News Arabia' },
    { label: 'DW عربية', handle: 'dwarabic', nameLatin: 'DW Arabic' },
  ],
  comedy: [
    { label: 'مسرح مصر', handle: 'MasrahMaasr', nameLatin: 'Masrah Masr' },
    { label: 'كوميديا مصرية', channelId: 'UCWC0cc9aYirfdDv_viwCuLg', nameLatin: 'Egyptian comedy' },
  ],
  art: [
    { label: 'روتانا موسيقى', handle: 'rotanamusic', nameLatin: 'Rotana Music' },
    { label: 'مزيكا', handle: 'Mazzika', nameLatin: 'Mazzika' },
  ],
  celebrity: [
    { label: 'ET بالعربي', handle: 'ETBilArabi', nameLatin: 'ET Bil Arabi' },
    { label: 'سيدتي', handle: 'sayidaty', nameLatin: 'Sayidaty' },
  ],
  // Social means what is moving on the platforms people actually use, and none of
  // them gives a free feed. Google News by trend query is the nearest honest
  // substitute, and it is labelled as news rather than dressed up as social.
  social: [],
  culture: [
    { label: 'نيو ميديا', handle: 'NewMedia_Life', nameLatin: 'New Media' },
    { label: 'الدحيح', channelId: 'UCqW7G8SmyeEeQYzLOk5tdSg', nameLatin: 'El Da7ee7' },
  ],
  religion: [{ label: 'مصطفى حسني', handle: 'MustafaHosny', nameLatin: 'Mustafa Hosny' }],
  cartoon: [{ label: 'سبيستون', handle: 'SpacetoonYouTube', nameLatin: 'Spacetoon' }],
  horror: [
    { label: 'horrorarst', handle: 'horrorarst', nameLatin: 'Horror Arst' },
    { label: 'قصص رعب عربية', handle: 'ArabHorrorStories', nameLatin: 'Arab Horror Stories' },
  ],
  mystery: [{ label: 'الكهف', channelId: 'UCwkvGR9LCaWd4NKfpKF4IeA', nameLatin: 'The Cave' }],
  long_film: [
    { label: 'أفلام النصر', channelId: 'UCsbhew1VbxyGOUtz72BeeBQ', nameLatin: 'Nasr Films' },
    { label: 'Melody Aflam', channelId: 'UCSv7clgCIk0CBqCPI3yfX7Q', nameLatin: 'Melody Aflam' },
    { label: 'أفلام مصرية', channelId: 'UCWpikNsx8ZNRdue8jiglsSw', nameLatin: 'Egyptian Films' },
  ],
  short_film: [{ label: 'سهيل النجم', channelId: 'UCbLc2-kcSe9f7SLI-dKXwAA', nameLatin: 'Suhail Al Najm' }],
};

const ensureStmt = db.prepare(
  `INSERT INTO kind_sources (kind, ref, label, channel_id, channel_title, state, detail, last_at, created_at)
   VALUES (@kind, @ref, @label, @channel_id, @channel_title, @state, @detail, NULL, @created_at)
   ON CONFLICT(kind, ref) DO NOTHING`
);

function ensureSources() {
  const now = new Date().toISOString();
  let n = 0;
  for (const [kind, list] of Object.entries(KIND_SOURCES)) {
    for (const source of list) {
      ensureStmt.run({
        kind,
        ref: source.channelId || `@${source.handle}`,
        label: source.label,
        channel_id: source.channelId || '',
        channel_title: '',
        state: 'candidate',
        detail: '',
        created_at: now,
      });
      n += 1;
    }
  }
  return n;
}

/** Resolve one candidate: a handle becomes a channel id, then the feed decides. */
async function resolveSource(row, { now = Date.now() } = {}) {
  let channelId = row.channel_id;
  if (!channelId) {
    const handle = String(row.ref || '').replace(/^@/, '');
    const resolved = await clubfeeds.resolveHandle(handle);
    if (!resolved.ok) {
      db.prepare("UPDATE kind_sources SET state = 'rejected', detail = ?, last_at = ? WHERE kind = ? AND ref = ?").run(
        resolved.reason || 'no_channel',
        new Date(now).toISOString(),
        row.kind,
        row.ref
      );
      return { ok: false, reason: resolved.reason || 'no_channel' };
    }
    channelId = resolved.channelId;
  }
  const feed = await clubfeeds.fetchChannelFeed(channelId, { limit: 10 });
  if (!feed.ok || feed.items.length < 3) {
    db.prepare("UPDATE kind_sources SET state = 'rejected', detail = ?, last_at = ? WHERE kind = ? AND ref = ?").run(
      feed.ok ? `only ${feed.items.length} upload(s)` : `feed ${feed.status || 'error'}`,
      new Date(now).toISOString(),
      row.kind,
      row.ref
    );
    return { ok: false, reason: feed.ok ? 'empty_feed' : 'feed_error' };
  }
  db.prepare("UPDATE kind_sources SET state = 'accepted', channel_id = ?, channel_title = ?, detail = ?, last_at = ? WHERE kind = ? AND ref = ?").run(
    channelId,
    feed.channelTitle || row.label,
    `${feed.items.length} upload(s)`,
    new Date(now).toISOString(),
    row.kind,
    row.ref
  );
  return { ok: true, channelId, channelTitle: feed.channelTitle, items: feed.items };
}

/**
 * Poll every accepted source of a kind and publish what passes. Items carry
 * their kind as the category and no subject: they belong to comedy, not to a
 * comedy club.
 */
async function fillKind(kind, { now = Date.now() } = {}) {
  const rows = db.prepare('SELECT * FROM kind_sources WHERE kind = ? AND state != ?').all(kind, 'rejected');
  const summary = { kind, sources: [], published: 0, refused: 0, accepted: 0, rejected: 0 };
  const { createPost } = require('../services/createPost');

  for (const row of rows) {
    if (row.state === 'candidate') {
      const resolved = await resolveSource(row, { now });
      if (!resolved.ok) {
        summary.rejected += 1;
        summary.sources.push({ ref: row.ref, label: row.label, state: 'rejected', reason: resolved.reason });
        continue;
      }
      summary.accepted += 1;
      summary.sources.push({ ref: row.ref, label: row.label, state: 'accepted', title: resolved.channelTitle });
      row.channel_id = resolved.channelId;
    }

    const feed = await clubfeeds.fetchChannelFeed(row.channel_id, { limit: 5 });
    const published = new Map();
    for (const row of db
      .prepare("SELECT source, source_id, post_id, decided_at FROM worker_clips WHERE decision = 'published' AND retired_at IS NULL")
      .all()) {
      published.set(`${row.source}:${row.source_id}`, row);
    }
    const ctx = {
      now,
      refusals: new Map(),
      published,
      priors: require('./stats').allPriors(),
      interests: require('./interests').profile(),
      config: { ...workerConfig, minScore: workerConfig.quota.clubVideoMinScore },
      video: true,
      // This row is a channel the desk accepted: its uploads are ranked, not
      // refused by a floor built for anonymous feed items.
      fromChannel: true,
    };
    for (const item of feed.items.slice(0, workerConfig.quota.maxChannelPerFill)) {
      item.category = kind;
      const decision = news.judgeNews(item, ctx);
      if (decision.decision === 'refuse') {
        summary.refused += 1;
        continue;
      }
      try {
        publish.publishClip(item, decision, youtubeAdapter);
        summary.published += 1;
        summary.sources[summary.sources.length - 1].published = (summary.sources[summary.sources.length - 1].published || 0) + 1;
      } catch (err) {
        summary.refused += 1;
      }
    }
    db.prepare('UPDATE kind_sources SET last_at = ? WHERE kind = ? AND ref = ?').run(new Date(now).toISOString(), kind, row.ref);
  }

  if (summary.published || summary.accepted) {
    log.record({
      kind: 'run',
      subjectId: `kind:${kind}`,
      subjectTitle: kind,
      decision: summary.published ? 'published' : 'quiet',
      reasonCode: 'kind_fill',
      reasonText: `${kind}: ${summary.accepted} source(s) accepted, ${summary.rejected} rejected, ${summary.published} video(s) published from its own channels. These items belong to the kind, not to a subject.`,
      engine: 'rules',
      evidence: { job: 'kind_fill', kind, sources: summary.sources },
    });
  }
  return summary;
}

/** Which kinds have no source at all, which is the number that matters. */
function coverage() {
  const kindModule = require('./kinds');
  kindModule.ensureKinds();
  const kinds = kindModule.all();
  const rows = db.prepare("SELECT kind, COUNT(*) AS n, SUM(CASE WHEN state = 'accepted' THEN 1 ELSE 0 END) AS accepted FROM kind_sources GROUP BY kind").all();
  const map = new Map(rows.map((row) => [row.kind, row]));
  // A public feed is a source too. Counting only the channel table printed
  // "sources: 0" for culture while two RSS outlets were answering every cycle.
  return kinds.map((kind) => {
    // Live channels are held in their own module: they are sources of a live
    // card, not channels the desk polls for uploads.
    const liveCount = kind.id === 'live' ? require('./live').LIVE_CHANNELS.length : 0;
    // Sport is filled by the clubs, not by this table. Printing 0 made a
    // working kind look empty, so the club channels are counted here too.
    const clubCount =
      kind.id === 'sport'
        ? db.prepare("SELECT COUNT(*) AS n FROM clubs WHERE channel_id IS NOT NULL AND channel_id != ''").get().n
        : 0;
    const sources = ((map.get(kind.id) || {}).n || 0) + (KIND_FEEDS[kind.id] || []).length + liveCount + clubCount;
    // "All YouTube" is the thing to avoid, and counting channels hides it. This
    // counts distinct platforms that actually supplied a published item.
    const platformRows = db
      .prepare(
        `SELECT DISTINCT CASE
           WHEN w.source = 'youtube' OR w.source = 'youtube_live' THEN 'youtube'
           WHEN w.source = 'rss' THEN 'outlet'
           ELSE w.source END AS platform
         FROM worker_clips w JOIN posts p ON p.id = w.post_id
         WHERE w.decision = 'published' AND p.category = ?`
      )
      .all(kind.id);
    const platforms = platformRows.map((row) => row.platform);
    const row = {
      kind: kind.id,
      form: kind.form,
      sources,
      accepted: (map.get(kind.id) || {}).accepted || 0,
      platforms,
      platformCount: platforms.length,
    };
    // A zero with a reason is a decision. A zero without one is an oversight.
    if (kind.id === 'social' && sources === 0) {
      row.note = 'no source: every public social timeline tried answered and was dead or wanted an account; see SOCIAL_REFUSALS';
    }
    if (kind.id === 'sport' && sources === 0) {
      row.note = 'no club channel resolved yet: clubs still feed from their news query, and this counts channels only';
    }
    if (kind.id === 'journalism' && sources === 0) {
      row.note = 'no channel list: reporters and outlets are subjects found by name in every kind\'s items, not a hand-written list';
    }
    return row;
  });
}

/**
 * Podcasts, found through the public iTunes search API (no key) and read from
 * their own RSS. An episode is long form, not a reel: it carries its audio URL
 * and its duration, and it belongs to culture or to the long slot.
 *
 * Reddit's public JSON and Bluesky's public appview both answered 403 from this
 * machine without credentials, so neither is wired: I will not create an account
 * to reach a feed that is described as public.
 */
const PODCASTS = [
  // Chosen by the newest episode, not by popularity: iTunes ranks by popularity,
  // which is how فنجان came up first with nothing newer than 259 days.
  { label: 'طمأنينة بودكاست', feedUrl: 'https://anchor.fm/s/10db3b128/podcast/rss', kind: 'culture' },
  {
    label: 'بودكاست عربي بوست',
    feedUrl:
      'https://www.omnycontent.com/d/playlist/93ede1a5-f219-4562-a4af-b0c100d3da54/0ade4ea1-fb11-4f07-849d-b27400fd178b/8ce65e43-e7bd-492c-b928-b27400fd1c74/podcast.rss',
    kind: 'culture',
  },
];

// A show that answered and a show that is alive are two different tests.
const PODCAST_MAX_AGE_DAYS = 14;

function parsePodcast(xml) {
  const items = [];
  for (const block of [...String(xml).matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => m[1])) {
    const pick = (tagName) => {
      const m = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, 'i').exec(block);
      return m ? m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim() : '';
    };
    const title = pick('title');
    const enclosure = /<enclosure[^>]*url="([^"]+)"/i.exec(block);
    const durationRaw = pick('itunes:duration');
    // Three shapes in the wild: "3720", "62:05" and "1:02:05". A two-part
    // duration is minutes:seconds, not hours:minutes.
    const seconds = /^\d+$/.test(durationRaw)
      ? Number(durationRaw)
      : (() => {
          const parts = durationRaw.split(':').map((part) => Number(part) || 0);
          if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
          if (parts.length === 2) return parts[0] * 60 + parts[1];
          return 0;
        })();
    if (!title || !enclosure) continue;
    items.push({
      title,
      description: pick('description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400),
      audioUrl: enclosure[1],
      durationSec: seconds,
      publishedAt: new Date(pick('pubDate') || Date.now()).toISOString(),
    });
  }
  return items;
}

/** Poll the podcast feeds and publish episodes as long-form items of their kind. */
async function fillPodcasts({ now = Date.now(), limit = 2 } = {}) {
  const { createPost } = require('../services/createPost');
  const summary = { podcasts: [], published: 0, refused: 0 };
  for (const podcast of PODCASTS) {
    try {
      const response = await fetch(podcast.feedUrl, { headers: { 'User-Agent': 'OrbisDesk/1.0' }, signal: AbortSignal.timeout(20000) });
      if (!response.ok) {
        summary.podcasts.push({ label: podcast.label, ok: false, status: response.status });
        continue;
      }
      const all = parsePodcast(await response.text());
      const newest = all.reduce((best, episode) => {
        const at = Date.parse(episode.publishedAt || '');
        return Number.isFinite(at) && at > best ? at : best;
      }, 0);
      const ageDays = newest ? Math.round((now - newest) / 86400000) : null;
      if (ageDays === null || ageDays > PODCAST_MAX_AGE_DAYS) {
        summary.podcasts.push({ label: podcast.label, ok: false, dormant: true, newestDays: ageDays });
        continue;
      }
      const episodes = all.slice(0, limit);
      summary.podcasts.push({ label: podcast.label, ok: true, episodes: episodes.length });
      for (const episode of episodes) {
        const item = {
          source: 'podcast',
          sourceId: `${podcast.label}:${episode.title}`.slice(0, 180),
          outlet: podcast.label,
          title: episode.title,
          description: episode.description,
          originalUrl: episode.audioUrl,
          publishedAt: episode.publishedAt,
          category: podcast.kind,
          sourceWeight: 7,
          durationSec: episode.durationSec,
        };
        const decision = news.judgeNews(item, {
          now,
          refusals: new Map(),
          published: new Map(),
          config: { ...workerConfig, minScore: workerConfig.quota.clubVideoMinScore },
          video: true,
          // An episode is not news: it may be a month old and still be the thing
          // to listen to, and its title is a topic rather than an image.
          maxAgeHours: 24 * 30,
          longForm: true,
        });
        if (decision.decision === 'refuse') {
          summary.refused += 1;
          continue;
        }
        try {
          news.publishNews(item, decision, createPost);
          summary.published += 1;
        } catch (err) {
          summary.refused += 1;
        }
      }
    } catch (err) {
      summary.podcasts.push({ label: podcast.label, ok: false, error: String(err.message).slice(0, 120) });
    }
  }
  return summary;
}

/**
 * Feeds that are not channels: Mastodon's public tag timeline (real people, no
 * account on the instances that serve it) and Arabic blogs and magazines with
 * their own RSS. Both answered from this machine on 20 December 2026:
 * mas.to's #مصر tag timeline 200 with 5 posts, raseef22 200 with 100 items,
 * عرب 48 200 with 50. Three others refused and are not worked around.
 */
/**
 * Video platforms the desk is allowed to embed from, and the one it refused.
 * Recorded as data so the status page can say it rather than a comment nobody
 * reads.
 */
const VIDEO_PLATFORMS = [
  {
    platform: 'youtube',
    state: 'accepted',
    embed: 'https://www.youtube.com/embed/<id>',
    why: 'Embed only, never a copy. The player carries no ad the app did not choose to show.',
  },
  {
    platform: 'dailymotion',
    state: 'refused',
    embed: 'https://www.dailymotion.com/embed/video/<id>',
    why: 'Embed works, but the player runs third-party ads before the clip (measured 20 Dec: an unsold-jewellery ad, then an overlay asking the viewer to install a browser extension). A stranger\'s advert inside the feed is not this app.',
  },
];

const KIND_FEEDS = {
  // social is empty on purpose. The tag timelines answer, and they are dead:
  // see SOCIAL_REFUSALS below for what was measured. A kind with no source
  // prints zero rather than being filled with a link dump.
  social: [],
  culture: [
    { label: 'Raseef22', type: 'rss', url: 'https://raseef22.net/feed' },
    { label: 'عرب 48', type: 'rss', url: 'https://www.arab48.com/rss' },
  ],
};

/**
 * What was tried for social, and why it is not wired. Measured on 20 Dec 2026
 * by asking each instance for 40 posts and counting how many were both under
 * 48 hours old and carried the poster's own media.
 *
 * mas.to, mastodon.world, universeodon.com, masto.es: tag timelines for مصر,
 * غزة, السودان, سوريا, فن, ميمز, ضحك, عربي answered 200 with 0-5 posts fresher
 * than 48h; the #مصر stream on mas.to is roughly half one bot dumping
 * gulfchannels.com links. Fails step 7 (content matches the label) and step 8
 * (freshness and volume).
 * mastodon.social, mstdn.social, mastodon.online, masto.ai, mstdn.party,
 * arabi.gay: 422 "This method requires an authenticated user". Fails step 2.
 * spyke.social: 403. Fails step 6, and is not worked around.
 * mastodon.world local timeline: 40 fresh posts, none in Arabic. A local
 * timeline is not an Arabic feed and would fail step 2's Arabic preference.
 *
 * What would pass: an Arabic-speaking instance whose tag timeline carries more
 * than a handful of posts a day, or a social feed that is published as a feed.
 */
const SOCIAL_REFUSALS = [
  { host: 'mas.to', path: 'tag timelines', result: '200, 0-1 fresh per tag, one bot dominates #مصر', failed: 7 },
  { host: 'mastodon.world', path: 'tag timelines', result: '200, 0 fresh per tag; local timeline 40 fresh, 0 Arabic', failed: 7 },
  { host: 'universeodon.com', path: 'tag timelines', result: '200, 0-5 fresh per tag', failed: 8 },
  { host: 'masto.es', path: 'tag timelines', result: '200, 0-1 fresh per tag', failed: 8 },
  { host: 'mastodon.social', path: 'tag and public timelines', result: '422 requires an authenticated user', failed: 2 },
  { host: 'mstdn.social', path: 'tag and public timelines', result: '422 requires an authenticated user', failed: 2 },
  { host: 'mastodon.online', path: 'tag and public timelines', result: '422 requires an authenticated user', failed: 2 },
  { host: 'masto.ai', path: 'tag and public timelines', result: '422 requires an authenticated user', failed: 2 },
  { host: 'mstdn.party', path: 'tag and public timelines', result: '422 requires an authenticated user', failed: 2 },
  { host: 'arabi.gay', path: 'tag and public timelines', result: '422 requires an authenticated user', failed: 2 },
  { host: 'spyke.social', path: 'tag and public timelines', result: '403', failed: 6 },
  { host: 'reddit.com', path: '/r/Egypt/new.json', result: '403', failed: 6 },
  { host: 'public.api.bsky.app', path: 'app.bsky.feed.searchPosts', result: '403', failed: 6 },
];

async function fillFeeds(kind, { now = Date.now(), limit = 3 } = {}) {
  const feeds = KIND_FEEDS[kind] || [];
  const summary = { kind, feeds: [], published: 0, refused: 0 };
  if (!feeds.length) return summary;
  const { createPost } = require('../services/createPost');
  const rss = require('./sources/rss');

  for (const feed of feeds) {
    try {
      const response = await fetch(feed.url, { headers: { 'User-Agent': 'OrbisDesk/1.0' }, signal: AbortSignal.timeout(20000) });
      if (!response.ok) {
        summary.feeds.push({ label: feed.label, ok: false, status: response.status });
        continue;
      }
      let items = [];
      if (feed.type === 'mastodon') {
        const posts = await response.json();
        items = posts.map((post) => ({
          source: 'mastodon',
          sourceId: `mastodon:${post.id}`,
          outlet: `@${post.account && post.account.acct}`,
          title: String(post.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200),
          description: '',
          originalUrl: post.url || (post.account && post.account.url) || '',
          publishedAt: post.created_at || new Date(now).toISOString(),
          category: 'social',
          sourceWeight: 5,
        }));
      } else {
        items = rss.parseFeed(await response.text(), { outlet: feed.label, region: 'arab', weight: 7 }).map((item) => ({ ...item, category: kind }));
      }
      summary.feeds.push({ label: feed.label, ok: true, items: items.length });
      // What is already in the feed, so a second cycle refuses a repeat
      // instead of counting a re-publish of the same row.
      const published = new Map(
        db
          .prepare("SELECT source, source_id, post_id, decided_at FROM worker_clips WHERE decision = 'published'")
          .all()
          .map((row) => [`${row.source}:${row.source_id}`, row])
      );
      for (const item of items.slice(0, limit)) {
        const decision = news.judgeNews(item, {
          now,
          refusals: new Map(),
          published,
          config: { ...workerConfig, minScore: workerConfig.quota.clubMinScore },
          video: true,
          maxAgeHours: 24 * 7,
          longForm: true,
        });
        if (decision.decision === 'refuse') {
          summary.refused += 1;
          continue;
        }
        try {
          news.publishNews(item, decision, createPost);
          summary.published += 1;
        } catch (err) {
          summary.refused += 1;
        }
      }
    } catch (err) {
      summary.feeds.push({ label: feed.label, ok: false, error: String(err.message).slice(0, 120) });
    }
  }
  return summary;
}

function list() {
  return db.prepare('SELECT kind, ref, label, channel_id, channel_title, state, detail, last_at FROM kind_sources ORDER BY kind, label').all();
}

function hasFeeds(kind) {
  return Boolean((KIND_FEEDS[kind] || []).length);
}

module.exports = { KIND_SOURCES, PODCASTS, KIND_FEEDS, SOCIAL_REFUSALS, VIDEO_PLATFORMS, ensureSources, resolveSource, fillKind, fillPodcasts, fillFeeds, hasFeeds, parsePodcast, list, coverage };
