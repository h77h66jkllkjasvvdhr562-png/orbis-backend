'use strict';

/**
 * Live channels, embedded, never copied and never checked by reading a page.
 *
 * The embed URL `https://www.youtube.com/embed/live_stream?channel=<id>` is the
 * channel's own stream and always points at whatever it is broadcasting now, so
 * a live entry needs no key and no page read to exist. What it must not do is
 * claim a check we did not make: the label says "بث مباشر — <channel>", the name
 * of a channel that broadcasts around the clock, and never "مباشر الآن", which
 * would be a status we cannot see.
 *
 * A live entry is not a reel: it has no end, so it goes in its own kind, its own
 * slot and its own rate, and it is never counted as a served video.
 */

const LIVE_CHANNELS = [
  { label: 'الجزيرة', channelId: 'UCfiwzLy-8yKzIbsmZTzxDgw', kind: 'news' },
  { label: 'BBC عربي', channelId: 'UCelk6aHijZq-GJBBB9YpReA', kind: 'news' },
  { label: 'سكاي نيوز عربية', channelId: 'UCIJXOvggjKtCagMfxvcCzAA', kind: 'news' },
];

const EMBED_BASE = 'https://www.youtube.com/embed/live_stream?channel=';

/** The embed URL for a channel's current live stream. */
function embedUrl(channelId) {
  return `${EMBED_BASE}${encodeURIComponent(channelId)}`;
}

/** Where a reader goes when the channel is not broadcasting: its own page. */
function channelUrl(channelId) {
  return `https://www.youtube.com/channel/${channelId}`;
}

/**
 * The live entries the desk publishes. One per channel, stable: the same entry
 * is refreshed rather than republished, so a reader does not see the same live
 * card as a new item every cycle.
 */
function liveItems() {
  return LIVE_CHANNELS.map((channel) => ({
    source: 'youtube_live',
    sourceId: `live:${channel.channelId}`,
    outlet: channel.label,
    creatorName: channel.label,
    creatorUrl: channelUrl(channel.channelId),
    title: `بث مباشر — ${channel.label}`,
    description: `القناة تبث على مدار الساعة. إن لم تكن تبث الآن، الرابط يفتح صفحة القناة.`,
    originalUrl: channelUrl(channel.channelId),
    embedUrl: embedUrl(channel.channelId),
    publishedAt: new Date(0).toISOString(),
    category: 'live',
    kind: 'live',
    live: true,
    durationSec: 0,
    sourceWeight: 8,
  }));
}

module.exports = { LIVE_CHANNELS, liveItems, publishLive, embedUrl, channelUrl };

/**
 * Publish the live entries. A live card is stable: it is published once and
 * refreshed, never re-served as a new item every cycle, and it carries no
 * duration and no score because there is nothing to judge - it is a channel's
 * own stream with the channel named and linked.
 */
function publishLive({ now = Date.now() } = {}) {
  const db = require('../db');
  const crypto = require('crypto');
  const publishModule = require('./publish');
  const { createPost } = require('../services/createPost');
  const desk = publishModule.ensureDesk();
  const stamp = new Date(now).toISOString();
  const summary = { published: 0, existing: 0, items: [] };

  for (const item of liveItems()) {
    const already = db
      .prepare("SELECT post_id FROM worker_clips WHERE source = ? AND source_id = ? AND decision = 'published'")
      .get(item.source, item.sourceId);
    if (already) {
      summary.existing += 1;
      summary.items.push({ channel: item.outlet, postId: already.post_id, state: 'already_live' });
      continue;
    }
    const postId = createPost({
      userId: desk.id,
      body: {
        content: `${item.title}\n${item.description}\nالمصدر: ${item.outlet} — ${item.originalUrl}`,
        kind: 'post',
        title: item.title.slice(0, 200),
        category: 'live',
        city: '',
        seriesName: 'بث مباشر',
      },
    });
    db.prepare(
      `INSERT INTO worker_clips (
         id, source, source_id, title, creator_name, creator_url, original_url, embed_url,
         thumbnail_url, duration_sec, published_at, region, region_score, quality_score,
         decision, reason_code, reason_text, post_id, media_url, storage_key, size_bytes,
         hidden, club_id, velocity, first_seen_at, decided_at
       ) VALUES (
         @id, @source, @source_id, @title, @creator_name, @creator_url, @original_url, @embed_url,
         '', 0, @published_at, 'arab', 0, 0,
         'published', 'live_channel', @reason_text, @post_id, '', '', 0,
         0, NULL, 0, @first_seen_at, @decided_at
       )`
    ).run({
      id: crypto.randomUUID(),
      source: item.source,
      source_id: item.sourceId,
      title: item.title,
      creator_name: item.creatorName,
      creator_url: item.creatorUrl,
      original_url: item.originalUrl,
      embed_url: item.embedUrl,
      published_at: stamp,
      reason_text: `Took it: ${item.outlet} broadcasts around the clock; embedded from the channel, not copied, and labelled as a live channel rather than a verified live event.`,
      post_id: postId,
      first_seen_at: stamp,
      decided_at: stamp,
    });
    summary.published += 1;
    summary.items.push({ channel: item.outlet, postId, state: 'published' });
  }
  return summary;
}
