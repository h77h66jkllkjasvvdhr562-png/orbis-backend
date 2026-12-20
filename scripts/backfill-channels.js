#!/usr/bin/env node
'use strict';

/**
 * Walk every accepted channel's feed to the end of what it carries.
 *
 * The kinds cycle takes a few uploads per channel and stops, so a channel with
 * fifteen entries leaves ten of them never looked at. This walks the whole
 * fifteen, one channel at a time, with a pause and a backoff: YouTube answers
 * 503 when it is asked too fast, and a 503 is a throttle, not a verdict.
 *
 *   node scripts/backfill-channels.js [--channels 3] [--pause 1500]
 */

const db = require('../src/db');
const news = require('../src/worker/news');
const workerConfig = require('../src/worker/config');
const clubfeeds = require('../src/worker/sources/clubfeeds');
const stats = require('../src/worker/stats');
const interests = require('../src/worker/interests');
const { createPost } = require('../src/services/createPost');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? Number(process.argv[index + 1]) : fallback;
};

// Breadth first: a few per channel per pass, every channel, then again. Two
// videos from each of twenty channels is a better feed than fifteen from one,
// for the same number of requests. A 503 moves to the next channel rather than
// retrying this one: the throttle is per machine, and waiting on one channel
// wastes the window the others could use.
const ONLY_KIND = process.argv.includes('--kind') ? process.argv[process.argv.indexOf('--kind') + 1] : null;
const PASSES = arg('passes', 2);
const PER_CHANNEL = arg('per-channel', 3);
const PAUSE = arg('pause', 700);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function feed(channelId) {
  const response = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, {
    headers: { 'User-Agent': 'OrbisDesk/1.0' },
    signal: AbortSignal.timeout(20000),
  });
  if (response.ok) return { ok: true, xml: await response.text() };
  return { ok: false, status: response.status };
}

function itemsFrom(xml, row) {
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((match) => match[1]);
  return entries.map((entry) => {
    const pick = (tag) => {
      const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(entry);
      return m ? m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim() : '';
    };
    return {
      source: 'youtube',
      sourceId: pick('yt:videoId'),
      title: pick('title'),
      description: pick('media:description'),
      outlet: row.label,
      creatorName: row.label,
      originalUrl: `https://www.youtube.com/watch?v=${pick('yt:videoId')}`,
      publishedAt: pick('published'),
      category: row.kind,
      sourceWeight: 8,
    };
  }).filter((item) => item.sourceId && item.title);
}

async function main() {
  // Breadth means the channels that have contributed least go first, not the
  // ones that happen to be oldest in the table. A shelf that is a third one
  // news channel is narrow however many videos it holds.
  const rows = db
    .prepare(
      `SELECT ks.kind, ks.ref, ks.channel_id, ks.label,
              (SELECT COUNT(*) FROM worker_clips w
                WHERE w.decision = 'published' AND w.creator_name = ks.label) AS have
         FROM kind_sources ks
        WHERE ks.state != 'rejected' AND ks.channel_id IS NOT NULL AND ks.channel_id != ''
          AND (@kind IS NULL OR ks.kind = @kind)
        ORDER BY have ASC, ks.last_at ASC`
    )
    .all({ kind: ONLY_KIND });

  const published = new Map(
    db.prepare("SELECT source, source_id, post_id, decided_at FROM worker_clips WHERE decision = 'published'").all()
      .map((row) => [`${row.source}:${row.source_id}`, row])
  );
  const seen = new Set(
    db.prepare('SELECT source, source_id FROM worker_clips').all().map((row) => `${row.source}:${row.source_id}`)
  );

  // Breadth at the shelf, not only at the walk: a kind that already holds more
  // than its share stops taking new items, or four news channels publishing
  // every cycle will quietly turn the feed back into a news feed.
  // 0.40 froze the shelf at 282: news sat at 40.1%, every news item was held,
  // and the other kinds had nothing new that hour - so a cap meant to keep the
  // mix varied stopped the shelf growing at all. 0.45 keeps news from running
  // away while leaving room for it to land when nothing else has.
  const KIND_SHARE_CAP = Number(process.env.WORKER_KIND_SHARE_CAP || 0.45);
  const kindCounts = Object.fromEntries(
    db
      .prepare("SELECT p.category AS kind, COUNT(*) AS n FROM worker_clips w JOIN posts p ON p.id = w.post_id WHERE w.decision = 'published' GROUP BY 1")
      .all()
      .map((row) => [row.kind, row.n])
  );
  let shelfTotal = Object.values(kindCounts).reduce((sum, n) => sum + n, 0);

  // News is paused until the shelf is level: it is the largest kind and the
  // plainest card, so it stops growing while the others catch up.
  const newsShare = shelfTotal ? (kindCounts.news || 0) / shelfTotal : 0;
  const skipNews = newsShare > 0.15;
  const summary = {
    passes: PASSES,
    perChannel: PER_CHANNEL,
    kindShareCap: KIND_SHARE_CAP,
    newsShare: Math.round(newsShare * 1000) / 10,
    newsPaused: skipNews,
    answered: 0,
    throttled: 0,
    published: 0,
    refused: 0,
    alreadySeen: 0,
    heldForBreadth: 0,
    channels: [],
  };
  for (let pass = 1; pass <= PASSES; pass += 1) {
    for (const row of rows) {
      if (skipNews && row.kind === 'news') {
        summary.channels.push({ channel: row.label, pass, status: 'news_paused' });
        continue;
      }
      const fetched = await feed(row.channel_id);
      if (!fetched.ok) {
        summary.throttled += 1;
        summary.channels.push({ channel: row.label, pass, status: `feed_${fetched.status}` });
        await sleep(PAUSE);
        continue;
      }
      summary.answered += 1;
      const items = itemsFrom(fetched.xml, row);
      let took = 0;
      let skipped = 0;
      let refused = 0;
      for (const item of items) {
        if (took >= PER_CHANNEL) break;
        const kind = item.category;
        const share = shelfTotal ? (kindCounts[kind] || 0) / shelfTotal : 0;
        if (share >= KIND_SHARE_CAP) {
          summary.heldForBreadth += 1;
          continue;
        }
      const key = `${item.source}:${item.sourceId}`;
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      const decision = news.judgeNews(item, {
        now: Date.now(),
        refusals: new Map(),
        published,
        priors: stats.allPriors(),
        interests: interests.profile(),
        config: { ...workerConfig, minScore: workerConfig.quota.clubVideoMinScore },
        video: true,
        fromChannel: true,
      });
      if (decision.decision === 'refuse') {
        refused += 1;
        db.prepare(
          `INSERT INTO worker_clips (id, source, source_id, title, creator_name, creator_url, original_url,
             embed_url, thumbnail_url, duration_sec, published_at, region, region_score, quality_score,
             decision, reason_code, reason_text, post_id, media_url, storage_key, size_bytes, hidden,
             club_id, velocity, first_seen_at, decided_at)
           VALUES (?, ?, ?, ?, ?, '', ?, '', '', 0, ?, ?, 0, 0, 'refused', ?, ?, NULL, '', '', 0, 0, NULL, 0, ?, ?)`
        ).run(
          require('crypto').randomUUID(), item.source, item.sourceId, item.title, item.outlet,
          item.originalUrl, item.publishedAt, decision.region ? decision.region.verdict : 'arab',
          decision.reasonCode, decision.reasonText, new Date().toISOString(), new Date().toISOString()
        );
        seen.add(key);
        continue;
      }
      news.publishNews(item, decision, createPost);
      published.set(key, { post_id: 'new' });
      seen.add(key);
      took += 1;
      kindCounts[kind] = (kindCounts[kind] || 0) + 1;
      shelfTotal += 1;
    }
      summary.published += took;
      summary.refused += refused;
      summary.alreadySeen += skipped;
      summary.channels.push({ channel: row.label, kind: row.kind, pass, entries: items.length, took, refused, alreadySeen: skipped });
      await sleep(PAUSE);
    }
  }
  console.log(JSON.stringify(summary, null, 1));
}

main().catch((error) => {
  console.error('backfill failed:', error && error.message);
  process.exit(1);
});
