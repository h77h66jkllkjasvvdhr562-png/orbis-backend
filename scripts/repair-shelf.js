#!/usr/bin/env node
'use strict';

/**
 * Repair what is already on the shelf.
 *
 * Two defects reached the app: escaped HTML in the text, and no image on any
 * news card. The fix belongs at ingest, but the rows already published need the
 * same treatment, or the feed keeps showing what the fix prevents.
 *
 *   node scripts/repair-shelf.js [--og] [--limit 50]
 *
 * --og also tries the article's own og:image for stories, falling back to the
 * outlet's mark when it does not resolve.
 */

const db = require('../src/db');
const { cleanText, isDirty } = require('../src/worker/textclean');
const { imageFor } = require('../src/worker/news');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? Number(process.argv[index + 1]) : fallback;
};
const OG = process.argv.includes('--og');
const LIMIT = arg('limit', 200);

async function ogImage(url) {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'OrbisDesk/1.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const html = await response.text();
    const match =
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html) ||
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html) ||
      /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i.exec(html);
    if (!match) return null;
    const value = match[1].trim();
    return /^https?:\/\//.test(value) ? value : new URL(value, url).toString();
  } catch (error) {
    return null;
  }
}

async function main() {
  const rows = db
    .prepare(
      `SELECT p.id, p.content, p.title, p.media_url, w.source, w.source_id, w.thumbnail_url, w.original_url, w.creator_name, p.category
         FROM worker_clips w JOIN posts p ON p.id = w.post_id
        WHERE w.decision = 'published'`
    )
    .all();

  const update = db.prepare('UPDATE posts SET content = ?, title = ?, media_url = ?, media_type = ?, updated_at = ? WHERE id = ?');
  const now = new Date().toISOString();
  let cleaned = 0;
  let imagesSet = 0;
  let ogResolved = 0;
  let ogTried = 0;

  for (const row of rows) {
    const content = cleanText(row.content, { max: 600 });
    const title = cleanText(row.title, { max: 200 });
    let image = row.media_url || null;
    if (!image) {
      image = imageFor({
        source: row.source,
        sourceId: row.source_id,
        thumbnailUrl: row.thumbnail_url,
        originalUrl: row.original_url,
        outlet: row.creator_name,
      });
    }
    if (OG && row.source === 'rss' && row.original_url && ogTried < LIMIT) {
      ogTried += 1;
      const found = await ogImage(row.original_url);
      if (found) {
        image = found;
        ogResolved += 1;
      }
    }
    if (content !== row.content || title !== row.title) cleaned += 1;
    if (image && image !== row.media_url) imagesSet += 1;
    update.run(content, title, image, image ? 'image' : null, now, row.id);
  }

  const after = db
    .prepare(
      `SELECT p.id, p.content, p.title, p.media_url FROM worker_clips w JOIN posts p ON p.id = w.post_id WHERE w.decision = 'published'`
    )
    .all();
  const stillDirty = after.filter((row) => isDirty(row.content) || isDirty(row.title));
  const noImage = after.filter((row) => !row.media_url);

  console.log(
    JSON.stringify(
      {
        rows: rows.length,
        textRepaired: cleaned,
        imagesSet,
        ogTried,
        ogResolved,
        stillDirty: stillDirty.length,
        withoutImage: noImage.length,
        dirtySamples: stillDirty.slice(0, 3).map((row) => String(row.content).slice(0, 80)),
        noImageSamples: noImage.slice(0, 3).map((row) => String(row.title).slice(0, 60)),
      },
      null,
      1
    )
  );
}

main().catch((error) => {
  console.error('repair failed:', error && error.message);
  process.exit(1);
});
