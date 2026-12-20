'use strict';

/**
 * The structured side of attribution.
 *
 * The caption already carries the creator's name and the link, so a client that
 * knows nothing about the trends desk still shows them. This is the same facts
 * as a field, for a client that wants to render a source chip, a "watch the
 * original" button or a platform mark instead of parsing text.
 *
 * A post that did not come from the desk returns null and the response shape is
 * exactly what it was before.
 */

const db = require('../db');

const select = db.prepare(
  `SELECT source, source_id, title, creator_name, creator_url, original_url, embed_url,
          thumbnail_url, region, quality_score, decided_at, retired_at, media_url
   FROM worker_clips WHERE post_id = ?`
);

/** A short label the app can render instead of an address. */
function labelFor(platform, creatorName) {
  if (platform === 'rss') return creatorName ? `اقرأ في ${creatorName}` : 'اقرأ في المصدر';
  if (platform === 'youtube') return 'شوف الأصل على YouTube';
  if (platform === 'mock') return 'الأصل: نسخة تجريبية';
  return creatorName ? `الأصل: ${creatorName}` : 'الأصل';
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (err) {
    return '';
  }
}

function forPost(postId) {
  if (!postId) return null;
  const row = select.get(postId);
  if (!row) return null;
  return {
    platform: row.source,
    // For display: a label and a host. `originalUrl` stays whole for opening;
    // a percent-encoded Arabic URL is unreadable on a card.
    label: labelFor(row.source, row.creator_name),
    host: hostOf(row.original_url),
    sourceId: row.source_id,
    creatorName: row.creator_name,
    creatorUrl: row.creator_url || null,
    originalUrl: row.original_url,
    embedUrl: row.embed_url || null,
    thumbnailUrl: row.thumbnail_url || null,
    region: row.region,
    qualityScore: row.quality_score,
    pickedAt: row.decided_at,
    // Present on a clip that stepped aside: the row and the credit stay, the
    // feed stops serving it.
    retiredAt: row.retired_at || null,
  };
}

const selectClub = db.prepare(
  `SELECT cl.id, cl.slug, cl.name, cl.initials, cl.color_primary
   FROM worker_clips c JOIN clubs cl ON cl.id = c.club_id
   WHERE c.post_id = ?`
);

/**
 * The club an item is about, in the small shape a tag needs. Null when the item
 * belongs to no club, which is the normal case for most news.
 */
function clubForPost(postId) {
  if (!postId) return null;
  const row = selectClub.get(postId);
  if (!row) return null;
  return { id: row.id, slug: row.slug, name: row.name, initials: row.initials, colorPrimary: row.color_primary };
}

module.exports = { forPost, clubForPost };
