'use strict';

/**
 * Turning an accepted clip into a reel in the app.
 *
 * Three rules live here, and they are the ones Ahmed set:
 *
 * 1. The creator's name and a link to the original travel with the clip. They
 *    are in the caption text, so a client that knows nothing about this worker
 *    still shows them, and they are also on the clip row, so the API can return
 *    them as a structured source block.
 * 2. The clip is published by one named account, not scattered across the demo
 *    users: the desk has a profile a person can open and see what it is.
 * 3. The bytes. A source whose terms allow us to keep a copy is stored through
 *    services/storage.js like any upload (local volume or Backblaze). A source
 *    whose terms do not allow it is published as the platform's own player plus
 *    its thumbnail, and the app plays it in-app without us keeping a copy.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');

const db = require('../db');
const config = require('../config');
const workerConfig = require('./config');
const storage = require('../services/storage');
const { createPost } = require('../services/createPost');
const log = require('./log');
const clubstore = require('./clubstore');

const CATEGORY_FALLBACK = 'general';

function ensureDesk() {
  const existing = db
    .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
    .get(workerConfig.desk.username);
  if (existing) return existing;

  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(),
    username: workerConfig.desk.username,
    email: null,
    phone: null,
    // The account is not meant to be signed into from a client. It gets a
    // random password nobody holds, rather than a shared default.
    password_hash: bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), config.bcryptRounds),
    display_name: workerConfig.desk.displayName,
    bio: workerConfig.desk.bio,
    avatar_url: workerConfig.desk.avatarUrl,
    created_at: now,
    updated_at: now,
  };
  db.prepare(
    `INSERT INTO users (id, username, email, phone, password_hash, display_name, bio, avatar_url, created_at, updated_at, account_kind)
     VALUES (@id, @username, @email, @phone, @password_hash, @display_name, @bio, @avatar_url, @created_at, @updated_at, 'desk')`
  ).run(row);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
}

function sourceLabel(item) {
  const labels = { youtube: 'YouTube', mock: 'نسخة تجريبية' };
  return labels[item.source] || item.source;
}

/**
 * The caption is the attribution. A reader who never opens a source block still
 * sees whose clip it is and where it came from.
 */
function captionFor(item) {
  // Plain Arabic labels, and no raw URL in the text. A percent-encoded Arabic
  // URL is five lines of noise in a card and pushes the credit off the screen;
  // the address is in the API's source block for the app to open, and the text
  // carries a short label a person can read and tap.
  const lines = [];
  if (item.title) lines.push(item.title.trim());
  if (item.creatorName) lines.push(`صاحب الفيديو: ${item.creatorName}`);
  lines.push(`شوف الأصل على ${sourceLabel(item)}`);
  lines.push(`من ${sourceLabel(item)}، الحقوق لأصحابها.`);
  return lines.join('\n').slice(0, 2000);
}

function hostedModeFor(adapter, item) {
  const policy = workerConfig.mediaPolicy;
  const canHost = Boolean(adapter.hostingAllowed) && item.media && item.media.kind === 'file';
  if (policy === 'embed') return false;
  if (policy === 'hosted') return canHost;
  // auto
  return canHost;
}

async function materialiseMedia(item, adapter) {
  if (hostedModeFor(adapter, item)) {
    const bytes = fs.readFileSync(item.media.path);
    const saved = await storage.save({
      bytes,
      originalName: path.basename(item.media.path),
      mimeType: item.media.mimeType || 'video/mp4',
    });
    return { mediaUrl: saved.url, mediaType: 'video', storageKey: saved.key, sizeBytes: saved.size, hosted: true };
  }
  const url = item.thumbnailUrl || (item.media && item.media.url) || '';
  return { mediaUrl: url, mediaType: 'image', storageKey: null, sizeBytes: 0, hosted: false };
}


/**
 * Velocity, computed before the insert: how many items of this kind arrived in
 * the last six hours, over how old this one is. Stored so the mixer and the log
 * can rank on it without recomputing.
 */
function velocityForItem(item, now = Date.now()) {
  const kinds = require('./kinds');
  const mixer = require('./mixer');
  const kind = kinds.kindOfCategory(item.category);
  const since = new Date(now - 6 * 3600 * 1000).toISOString();
  const recent = db
    .prepare("SELECT COUNT(*) AS n FROM worker_clips c JOIN posts p ON p.id = c.post_id WHERE c.decision = 'published' AND p.category = ? AND c.decided_at >= ?")
    .get(kind, since).n;
  const ageHours = item.publishedAt ? Math.max(0.25, (now - Date.parse(item.publishedAt)) / 3600000) : 0.25;
  return mixer.velocityFor({ kind, ageHours, recentInKind: recent + 1 });
}

/**
 * Publish one accepted clip.
 * @returns {Promise<{postId:string, mediaUrl:string, hosted:boolean, sizeBytes:number}>}
 */
async function publishClip(item, decision, adapter) {
  // Publishing is idempotent: the same source id can be reached twice in a cycle
  // (a channel polled twice, a story in two queries) and the second one must not
  // crash the process on a unique constraint or post a duplicate.
  const already = db
    .prepare("SELECT post_id FROM worker_clips WHERE source = ? AND source_id = ? AND decision = 'published'")
    .get(item.source, item.sourceId);
  if (already) return { postId: already.post_id, duplicate: true };

  const desk = ensureDesk();
  const media = await materialiseMedia(item, adapter);
  const now = new Date().toISOString();

  const postId = createPost({
    userId: desk.id,
    body: {
      content: captionFor(item),
      mediaUrl: media.mediaUrl,
      mediaType: media.mediaType,
      kind: 'reel',
      title: (item.title || '').slice(0, 200),
      durationSec: Math.max(0, Math.round(Number(item.durationSec) || 0)),
      seriesName: 'ترند',
      category: item.category || CATEGORY_FALLBACK,
      city: item.city || '',
    },
  });

  // An item that came from a club's own channel belongs to that club whatever
  // its title says; anything else is tagged from the text.
  const observedClub = clubstore.observeItem(item, item.source, { postId });
  const clubId = item.clubId || observedClub;
  db.prepare(
    `INSERT INTO worker_clips (
       id, source, source_id, title, creator_name, creator_url, original_url, embed_url,
       thumbnail_url, duration_sec, published_at, region, region_score, quality_score,
       decision, reason_code, reason_text, post_id, media_url, storage_key, size_bytes,
       hidden, club_id, velocity, first_seen_at, decided_at
     ) VALUES (
       @id, @source, @source_id, @title, @creator_name, @creator_url, @original_url, @embed_url,
       @thumbnail_url, @duration_sec, @published_at, @region, @region_score, @quality_score,
       'published', @reason_code, @reason_text, @post_id, @media_url, @storage_key, @size_bytes,
       0, @club_id, @velocity, @first_seen_at, @decided_at
     )`
  ).run({
    club_id: clubId,
    velocity: velocityForItem(item, Date.parse(now) || Date.now()),
    id: crypto.randomUUID(),
    source: item.source,
    source_id: item.sourceId,
    title: item.title || '',
    creator_name: item.creatorName || '',
    creator_url: item.creatorUrl || '',
    original_url: item.originalUrl || '',
    embed_url: item.embedUrl || '',
    thumbnail_url: item.thumbnailUrl || '',
    duration_sec: Math.round(Number(item.durationSec) || 0),
    published_at: item.publishedAt || null,
    region: decision.region.verdict,
    region_score: decision.region.score,
    quality_score: decision.score,
    reason_code: decision.reasonCode,
    reason_text: decision.reasonText,
    post_id: postId,
    media_url: media.mediaUrl || '',
    storage_key: media.storageKey || '',
    size_bytes: media.sizeBytes || 0,
    first_seen_at: now,
    decided_at: now,
  });

  return { postId, mediaUrl: media.mediaUrl, hosted: media.hosted, sizeBytes: media.sizeBytes };
}

// The refusals that are about the clip, and therefore worth remembering. A
// scheduling refusal (already published, over a cap) is not one of them.
const REMEMBERED_REFUSALS = [
  'no_creator',
  'no_source_link',
  'unsafe_content',
  'clickbait_spam',
  'not_a_clip',
  'too_short',
  'too_long',
  'no_meaning_here',
  'stale_trend',
  'not_worth_it',
];

/** Remember a refusal so the same clip is not judged twice. */
function rememberRefusal(item, decision) {
  db.prepare(
    `INSERT INTO worker_refusals (source, source_id, title, reason_code, reason_text, refused_at, times_seen)
     VALUES (@source, @source_id, @title, @reason_code, @reason_text, @refused_at, 1)
     ON CONFLICT(source, source_id) DO UPDATE SET
       times_seen = times_seen + 1,
       reason_code = @reason_code,
       reason_text = @reason_text,
       refused_at = @refused_at`
  ).run({
    source: item.source,
    source_id: item.sourceId,
    title: item.title || '',
    reason_code: decision.reasonCode,
    reason_text: decision.reasonText,
    refused_at: new Date().toISOString(),
  });
}

/**
 * The rolling window.
 *
 * A clip leaves the live set when it is older than the window, and leaving is a
 * retirement, not a delete: the row stays, the attribution stays, the link to
 * the original stays, and only the bytes we were storing are dropped. That is
 * what keeps storage flat while the feed stays current, and it is also why a
 * retired clip can never be re-published by accident: it is still on its row.
 */
async function retireExpired({ retentionHours, now = Date.now(), sources = null } = {}) {
  const cutoff = new Date(now - retentionHours * 3600 * 1000).toISOString();
  const filter = sources && sources.length ? `AND source IN (${sources.map(() => '?').join(', ')})` : '';
  const rows = db
    .prepare(
      `SELECT * FROM worker_clips
       WHERE decision = 'published' AND retired_at IS NULL AND decided_at < ? ${filter}
       ORDER BY decided_at ASC`
    )
    .all(cutoff, ...(sources && sources.length ? sources : []));

  const retired = [];
  for (const row of rows) {
    let purged = false;
    if (row.storage_key) {
      try {
        await storage.remove(row.storage_key);
        purged = true;
      } catch (err) {
        purged = false;
      }
    }
    const at = new Date().toISOString();
    db.prepare('UPDATE worker_clips SET retired_at = ?, media_purged_at = ? WHERE id = ?').run(
      at,
      purged ? at : null,
      row.id
    );
    log.record({
      kind: 'clip',
      subjectId: `${row.source}:${row.source_id}`,
      subjectTitle: row.title,
      decision: 'retired',
      reasonCode: 'window_retired',
      reasonText: `Retired: published ${Math.round((now - Date.parse(row.decided_at)) / 3600000)}h ago, past the ${retentionHours}h window. The row, the creator and the original link stay; ${purged ? 'the stored bytes are gone' : 'no bytes were stored'}.`,
      score: row.quality_score,
      engine: 'rules',
      evidence: { postId: row.post_id, storageKey: row.storage_key, purged },
      postId: row.post_id,
    });
    retired.push(row.post_id);
  }
  return retired;
}

module.exports = { ensureDesk, captionFor, publishClip, rememberRefusal, retireExpired, hostedModeFor, REMEMBERED_REFUSALS };
