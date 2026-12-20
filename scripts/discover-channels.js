#!/usr/bin/env node
'use strict';

/**
 * Find channels by what they publish, not by what they are called.
 *
 * A name extracted from a headline finds outlets; a video that ranks for a
 * query about a kind finds the person who makes that kind of video. This
 * searches YouTube for a few Arabic queries per starved kind, reads the
 * channelId off the videos that actually rank, and keeps the channels that
 * repeat across results - a channel with two videos in the results is a channel
 * that makes this kind of thing, not a lucky upload.
 *
 * Guards, in order: not already held, at least two videos in the results, not
 * channel furniture, not dormant. Dry by default: it reports and adds nothing.
 *
 *   node scripts/discover-channels.js [--kind comedy] [--add]
 */

const db = require('../src/db');

const QUERIES = {
  comedy: ['كوميديا مصرية', 'ستاند اب عربي'],
  mystery: ['ألغاز', 'قصص غامضة'],
  horror: ['قصص مرعبة', 'رعب حقيقي'],
  religion: ['محاضرات دينية', 'خطبة الجمعة'],
  gaming: ['ألعاب ببجي', 'العاب جديدة'],
  cartoon: ['كرتون عربي', 'كرتون اطفال'],
  art: ['موسيقى عربية', 'كليب جديد'],
  culture: ['وثائقي عربي', 'برنامج ثقافي'],
};

const GENERIC = new Set(['official', 'channel', 'tv', 'hd', 'live', 'news', 'قناة', 'تلفزيون']);

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const ADD = process.argv.includes('--add');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function search(query) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%253D%253D`;
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) return { ok: false, status: response.status };
  const html = await response.text();
  // Each video renderer carries both ids next to each other.
  const pairs = [...html.matchAll(/"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"[\s\S]{0,4000}?"browseId":"(UC[A-Za-z0-9_-]{22})"/g)]
    .map((match) => ({ videoId: match[1], channelId: match[2] }));
  return { ok: true, pairs };
}

async function feedInfo(channelId) {
  const response = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return { ok: false, status: response.status };
  const xml = await response.text();
  const title = (/<title>([^<]+)<\/title>/.exec(xml) || [])[1] || '';
  const dates = [...xml.matchAll(/<published>([^<]+)<\/published>/g)]
    .map((m) => new Date(m[1]).getTime())
    .filter(Number.isFinite);
  return { ok: dates.length >= 3, title: title.trim(), freshest: dates.length ? Math.max(...dates) : 0 };
}

async function main() {
  const only = arg('kind', null);
  const kinds = only ? [only] : Object.keys(QUERIES);
  const held = new Set(db.prepare("SELECT channel_id FROM kind_sources WHERE channel_id IS NOT NULL AND channel_id != ''").all().map((r) => r.channel_id));
  const summary = [];

  for (const kind of kinds) {
    const queries = QUERIES[kind] || [];
    const counts = new Map();
    const titles = new Map();
    let parsed = 0;
    let failed = 0;
    for (const query of queries) {
      const result = await search(query);
      if (!result.ok) {
        failed += 1;
        continue;
      }
      parsed += result.pairs.length;
      for (const pair of result.pairs) counts.set(pair.channelId, (counts.get(pair.channelId) || 0) + 1);
      await sleep(900);
    }

    const repeated = [...counts.entries()].filter(([, n]) => n >= 2);
    const survivors = [];
    for (const [channelId, n] of repeated) {
      if (held.has(channelId)) continue;
      const info = await feedInfo(channelId);
      if (!info.ok) continue;
      if (GENERIC.has(String(info.title).toLowerCase())) continue;
      if (!info.freshest || Date.now() - info.freshest > 14 * 24 * 3600 * 1000) continue;
      titles.set(channelId, info.title);
      survivors.push({ channelId, videosInResults: n, title: info.title });
      await sleep(700);
    }

    if (ADD) {
      for (const survivor of survivors) {
        db.prepare(
          `INSERT OR REPLACE INTO kind_sources (kind, ref, label, channel_id, channel_title, state, detail, last_at, created_at)
           VALUES (?, ?, ?, ?, ?, 'accepted', 'discovered:video_results', ?, ?)`
        ).run(kind, survivor.channelId, survivor.title, survivor.channelId, survivor.title, new Date().toISOString(), new Date().toISOString());
      }
    }

    summary.push({
      kind,
      queries: queries.length,
      searchFailures: failed,
      videosParsed: parsed,
      distinctChannels: counts.size,
      repeatedChannels: repeated.length,
      survivors: survivors.length,
      added: ADD ? survivors.length : 0,
      names: survivors.slice(0, 6).map((s) => `${s.title} (${s.videosInResults})`),
    });
    await sleep(800);
  }
  console.log(JSON.stringify({ dryRun: !ADD, summary }, null, 1));
}

main().catch((error) => {
  console.error('discovery failed:', error && error.message);
  process.exit(1);
});
