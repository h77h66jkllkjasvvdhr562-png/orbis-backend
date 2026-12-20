'use strict';

/**
 * Settings for the trends desk. Every value is an environment variable with a
 * default that is safe to run, so the worker starts without a key and says so
 * instead of failing silently.
 *
 * The three-minute cadence Ahmed asked for is the ceiling. What actually
 * decides the interval is the source's quota: the chart endpoint costs 1 unit
 * per region per call against a 10,000-unit day, so a 3-minute cycle with two
 * regions is about 960 units a day and fits. A source that needs search.list
 * (100 calls a day on the default quota) could not keep that pace, which is why
 * the adapter reports the units it spent and the runner stops at the budget.
 */

const config = require('../config');
const bool = config.bool;

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function list(value, fallback) {
  const parts = String(value || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return parts.length ? parts : fallback;
}

const worker = {
  // On by default in development so a fresh clone shows a live desk; the
  // switch below is what turns the source off, and it is checked on every cycle.
  enabled: bool(process.env.WORKER_ENABLED, true),

  // mock | youtube. One adapter swap, no other change.
  // Real sources by default. The mock catalogue exists to test the rules, and a
  // build that serves it to a reader is a demo wearing a caption that says so.
  // Tests set WORKER_SOURCE=mock explicitly; nothing else should.
  source: (process.env.WORKER_SOURCE || 'youtube').trim().toLowerCase(),

  // Ahmed's rates: a video every two minutes, a news post every minute. Both are
  // ceilings; the caps below, not the interval, decide how much actually lands.
  intervalSeconds: num(process.env.WORKER_INTERVAL_SECONDS, 120),
  news: {
    enabled: bool(process.env.WORKER_NEWS_ENABLED, true),
    intervalSeconds: num(process.env.WORKER_NEWS_INTERVAL_SECONDS, 60),
    maxPublishPerCycle: num(process.env.WORKER_NEWS_MAX_PUBLISH_PER_CYCLE, 1),
    maxPublishPerHour: num(process.env.WORKER_NEWS_MAX_PUBLISH_PER_HOUR, 6),
    feedShareCap: num(process.env.WORKER_NEWS_FEED_SHARE_CAP, 0.4),
    retentionHours: num(process.env.WORKER_NEWS_RETENTION_HOURS, 48),
    maxAgeHours: num(process.env.WORKER_NEWS_MAX_AGE_HOURS, 24),
  },
  // Clubs fill their own pages from their own sources. On by default: a page
  // that waits for a viewer is a page that is empty when the first one arrives.
  clubs: {
    enabled: bool(process.env.WORKER_CLUBS_ENABLED, true),
  },

  // Egypt every cycle; one other Arab market rotates, so the feed is Egyptian
  // first and regional second rather than a thin slice of everything.
  primaryRegion: (process.env.WORKER_PRIMARY_REGION || 'EG').trim().toUpperCase(),
  rotatingRegions: list(process.env.WORKER_REGIONS, ['SA', 'AE', 'MA', 'JO']),

  // Publishing is capped separately from fetching: the feed belongs to the
  // people in it, and a desk that fills every slot is a desk nobody reads.
  maxPublishPerCycle: num(process.env.WORKER_MAX_PUBLISH_PER_CYCLE, 2),
  maxPublishPerHour: num(process.env.WORKER_MAX_PUBLISH_PER_HOUR, 8),
  feedShareCap: num(process.env.WORKER_FEED_SHARE_CAP, 0.35),

  minScore: num(process.env.WORKER_MIN_SCORE, 60),
  maxAgeHours: num(process.env.WORKER_MAX_AGE_HOURS, 24 * 7),
  minDurationSec: num(process.env.WORKER_MIN_DURATION_SEC, 4),
  maxDurationSec: num(process.env.WORKER_MAX_DURATION_SEC, 180),

  // auto   = host the bytes when the adapter says its terms allow it, otherwise
  //          publish the platform's own player link
  // hosted = always keep a copy (only sane for sources that permit it)
  // embed  = never keep a copy, always play from the platform
  mediaPolicy: (process.env.WORKER_MEDIA_POLICY || 'auto').trim().toLowerCase(),

  // The rolling window. A clip older than this retires: the row and the
  // attribution stay, the feed stops serving it, the stored bytes are dropped.
  retentionHours: num(process.env.WORKER_RETENTION_HOURS, 72),

  // The model is the primary judge for region and meaning when it is
  // configured; the rules are the floor it cannot overrule. Costs are per
  // million tokens, and the numbers below are the ones the status endpoint uses
  // to report what the desk has spent today.
  model: {
    enabled: bool(process.env.WORKER_MODEL_ENABLED, true),
    batchSize: num(process.env.WORKER_MODEL_BATCH_SIZE, 10),
    dailyCallBudget: num(process.env.WORKER_MODEL_DAILY_CALL_BUDGET, 1000),
    priceInPerMillion: num(process.env.WORKER_MODEL_PRICE_IN, 0.1),
    priceOutPerMillion: num(process.env.WORKER_MODEL_PRICE_OUT, 0.5),
  },

  // Pixels. ffmpeg is optional: when it is not on the machine the check is
  // skipped and says so.
  visual: {
    enabled: bool(process.env.WORKER_VISUAL_ENABLED, true),
    ffmpeg: (process.env.WORKER_FFMPEG || 'ffmpeg').trim(),
  },

  // What the judgement reads back from what people actually watched.
  feedback: {
    enabled: bool(process.env.WORKER_FEEDBACK_ENABLED, true),
    minSamples: num(process.env.WORKER_FEEDBACK_MIN_SAMPLES, 5),
    maxBonus: num(process.env.WORKER_FEEDBACK_MAX_BONUS, 6),
  },

  dailyUnitBudget: num(process.env.WORKER_DAILY_UNIT_BUDGET, 2000),

  // The YouTube quota is one budget for everything the desk does with YouTube,
  // and the pages share it with the trend clips. A club poll is 2 units (the
  // uploads playlist, then the videos behind it); resolving a club's channel for
  // the first time is 100 units, once, and is never repeated for that club.
  quota: {
    dailyUnits: num(process.env.WORKER_QUOTA_DAILY_UNITS, 10000),
    // What the trend clips need is arithmetic, not a guess: cycles a day times
    // regions a cycle, one unit each. At two minutes and two regions it is 1,440.
    reserveForTrends: num(process.env.WORKER_QUOTA_TRENDS_RESERVE, 1600),
    clubPollIntervalSeconds: num(process.env.WORKER_CLUB_POLL_INTERVAL_SECONDS, 1800),
    clubNewsIntervalSeconds: num(process.env.WORKER_CLUB_NEWS_INTERVAL_SECONDS, 900),
    clubsPerCycle: num(process.env.WORKER_CLUBS_PER_CYCLE, 4),
    resolveChannelUnits: num(process.env.WORKER_CLUB_RESOLVE_UNITS, 100),
    pollUnits: num(process.env.WORKER_CLUB_POLL_UNITS, 2),
    maxPublishPerFill: num(process.env.WORKER_CLUB_MAX_PUBLISH_PER_FILL, 3),
    // Measured 20 Dec: at 2 per channel the shelf held 16 videos after a full
    // pass; at 6 it held 52 from the same feeds, and the pass after that
    // published nothing because everything offered had been taken or refused.
    // The ceiling is the fifteen entries a keyless feed carries, not this number.
    maxChannelPerFill: num(process.env.WORKER_CLUB_MAX_CHANNEL_PER_FILL, 6),
    // A club page's own bar. Lower than the general feed's because the club is
    // the reason the item is here, and higher than nothing because an item still
    // has to name an outlet and link to it.
    clubMinScore: num(process.env.WORKER_CLUB_MIN_SCORE, 45),
    clubMaxAgeHours: num(process.env.WORKER_CLUB_MAX_AGE_HOURS, 72),
    clubVideoMinScore: num(process.env.WORKER_CLUB_VIDEO_MIN_SCORE, 30),
    // A screen opens a dozen subjects at once, so one request pulls a little and
    // the rest fills on the next visit. A second per subject becomes a hung
    // screen at twenty.
    subjectFillPerRequest: num(process.env.WORKER_SUBJECT_FILL_PER_REQUEST, 2),
    subjectNewsIntervalSeconds: num(process.env.WORKER_SUBJECT_NEWS_INTERVAL_SECONDS, 900),
  },

  youtube: {
    apiKey: (process.env.YOUTUBE_API_KEY || '').trim(),
    baseUrl: (process.env.WORKER_YOUTUBE_BASE_URL || 'https://www.googleapis.com/youtube/v3').replace(/\/$/, ''),
    maxResults: num(process.env.WORKER_YOUTUBE_MAX_RESULTS, 25),
  },

  // Channels given to the desk as data: "ahly=@Alahly,zamalek=@ZamalekSC". A
  // handle is resolved once and stored; a channel id is used as given. This is
  // the keyless route, and the one that makes the video rate a scheduling
  // question rather than an accounts one.
  clubChannels: (() => {
    const raw = (process.env.WORKER_CLUB_CHANNELS || '').trim();
    if (!raw) return {};
    const map = {};
    for (const entry of raw.split(',')) {
      const [slug, channel] = entry.split('=');
      if (slug && channel) map[slug.trim()] = channel.trim();
    }
    return map;
  })(),

  // Operator token for /trends/*. Without it the routes answer only outside
  // production, and say why.
  adminToken: (process.env.WORKER_ADMIN_TOKEN || '').trim(),

  desk: {
    username: (process.env.WORKER_DESK_USERNAME || 'orbis.trends').trim(),
    displayName: (process.env.WORKER_DESK_NAME || 'ترند أوربيس').trim(),
    bio: (process.env.WORKER_DESK_BIO || 'حساب رسمي بيجمع ترندات مصر والوطن العربي، وبيقول كل مرة أخد إيه ورفض إيه وليه.').trim(),
    avatarUrl: '/static/avatars/face3.jpg',
  },

  // Language the decision log is written in for the operator. The captions the
  // app shows are Arabic; the log is English so it can be read by anyone
  // maintaining the server.
  logLimit: num(process.env.WORKER_LOG_LIMIT, 200),
};

worker.regionsForCycle = function regionsForCycle(cycleIndex) {
  const rotating = worker.rotatingRegions;
  const pick = rotating.length ? rotating[cycleIndex % rotating.length] : null;
  return pick && pick !== worker.primaryRegion ? [worker.primaryRegion, pick] : [worker.primaryRegion];
};

module.exports = worker;
