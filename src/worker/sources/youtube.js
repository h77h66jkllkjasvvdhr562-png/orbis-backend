'use strict';

/**
 * YouTube, through the official Data API.
 *
 * The endpoint is videos.list with chart=mostPopular, not search.list. That is a
 * design decision with a number behind it: a chart call costs 1 unit and can be
 * asked for one country's chart, while search.list is capped at 100 calls a day
 * on the default quota. A desk that wants to look every three minutes needs the
 * cheap call, and the chart is also the more honest question: what is popular in
 * Egypt right now, rather than what matches a word I typed.
 *
 *   https://developers.google.com/youtube/v3/determine_quota_cost
 *   https://developers.google.com/youtube/v3/docs/videos/list  (chart, regionCode)
 *
 * What this adapter will not do: download the video. The YouTube API Services
 * Developer Policies forbid downloading, importing, caching or storing copies of
 * YouTube audiovisual content without YouTube's prior written approval, and
 * forbid making it available for offline playback. So a YouTube clip travels as
 * metadata, a thumbnail URL and the official embed link, and the app plays it
 * with the YouTube player inside the app. The bytes stay at YouTube.
 *
 *   https://developers.google.com/youtube/terms/developer-policies  (III.1)
 *
 * The policy also asks that YouTube be identifiable as the source wherever its
 * data is shown; the caption and the clip's source block carry the channel name
 * and the link back to the video for that reason.
 */

const workerConfig = require('../config');

function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(String(iso || ''));
  if (!m) return 0;
  const [, d, h, min, s] = m;
  return (Number(d) || 0) * 86400 + (Number(h) || 0) * 3600 + (Number(min) || 0) * 60 + Math.round(Number(s) || 0);
}

function pickThumbnail(thumbs) {
  if (!thumbs) return '';
  for (const key of ['maxres', 'standard', 'high', 'medium', 'default']) {
    if (thumbs[key] && thumbs[key].url) return thumbs[key].url;
  }
  return '';
}

function toItem(video, region) {
  const snippet = video.snippet || {};
  const stats = video.statistics || {};
  const live = snippet.liveBroadcastContent === 'live';
  const upcoming = snippet.liveBroadcastContent === 'upcoming';
  return {
    source: 'youtube',
    sourceId: video.id,
    title: snippet.title || '',
    description: snippet.description || '',
    creatorName: snippet.channelTitle || '',
    creatorHandle: '',
    creatorUrl: snippet.channelId ? `https://www.youtube.com/channel/${snippet.channelId}` : '',
    originalUrl: `https://www.youtube.com/watch?v=${video.id}`,
    embedUrl: `https://www.youtube.com/embed/${video.id}`,
    thumbnailUrl: pickThumbnail(snippet.thumbnails),
    durationSec: parseDuration((video.contentDetails || {}).duration),
    publishedAt: snippet.publishedAt || new Date().toISOString(),
    stats: {
      views: Number(stats.viewCount) || 0,
      likes: Number(stats.likeCount) || 0,
      comments: Number(stats.commentCount) || 0,
    },
    regionHint: region,
    category: snippet.categoryId ? `yt:${snippet.categoryId}` : 'general',
    city: '',
    tags: Array.isArray(snippet.tags) ? snippet.tags.slice(0, 8) : [],
    live,
    upcoming,
    media: { kind: 'external', url: pickThumbnail(snippet.thumbnails) },
  };
}

class SourceError extends Error {
  constructor(code, message, meta = {}) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.meta = meta;
  }
}

module.exports = {
  name: 'youtube',
  label: 'YouTube',
  regions: true,
  // No copying of audiovisual content without written approval. See the header.
  hostingAllowed: false,
  playback: 'embed',
  unitsPerCall: 1,
  requires: {
    env: ['YOUTUBE_API_KEY'],
    approval: null,
    note: 'One API key from a Google Cloud project with YouTube Data API v3 enabled. No review, no business account.',
  },
  docs: [
    'https://developers.google.com/youtube/v3/determine_quota_cost',
    'https://developers.google.com/youtube/v3/docs/videos/list',
    'https://developers.google.com/youtube/terms/developer-policies',
  ],
  note: 'The only source with an open, key-only data API. Chart per country, 1 unit a call, 10,000 units a day by default.',

  isConfigured() {
    return Boolean(workerConfig.youtube.apiKey);
  },

  async fetchTrends({ regions = ['EG'], maxResults = 25 } = {}) {
    const key = workerConfig.youtube.apiKey;
    if (!key) {
      throw new SourceError(
        'YOUTUBE_KEY_MISSING',
        'YOUTUBE_API_KEY is not set, so the YouTube adapter cannot ask for a chart. Nothing was fetched and nothing was published.'
      );
    }

    const items = [];
    let unitsSpent = 0;

    for (const region of regions) {
      const url = new URL(`${workerConfig.youtube.baseUrl}/videos`);
      url.searchParams.set('part', 'snippet,statistics,contentDetails');
      url.searchParams.set('chart', 'mostPopular');
      url.searchParams.set('regionCode', region);
      url.searchParams.set('maxResults', String(Math.min(Math.max(maxResults, 1), 50)));
      url.searchParams.set('key', key);

      let response;
      try {
        response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      } catch (err) {
        throw new SourceError('YOUTUBE_UNREACHABLE', `Could not reach the YouTube API: ${err.message}`);
      }
      unitsSpent += 1;

      const raw = await response.text();
      let data = null;
      try {
        data = raw ? JSON.parse(raw) : null;
      } catch (err) {
        data = null;
      }

      if (!response.ok) {
        const reason = data && data.error && data.error.errors && data.error.errors[0] ? data.error.errors[0].reason : '';
        if (response.status === 403 && /quota/i.test(reason)) {
          throw new SourceError(
            'YOUTUBE_QUOTA_EXCEEDED',
            'The YouTube daily quota is used up. The desk stops fetching until the quota resets at midnight Pacific; it does not retry into a wall.',
            { unitsSpent }
          );
        }
        const detail = (data && data.error && data.error.message) || raw.slice(0, 200);
        throw new SourceError('YOUTUBE_ERROR', `YouTube answered HTTP ${response.status}: ${detail}`, { unitsSpent });
      }

      for (const video of (data && data.items) || []) {
        items.push(toItem(video, region));
      }
    }

    return { items, unitsSpent, cursor: null };
  },
};

module.exports.SourceError = SourceError;
