'use strict';

/**
 * Operator-only maintenance: repair the shelf published before the publisher
 * and media-type fixes landed at ingest.
 *
 * Mirrors src/worker/news.js publishItem():
 *  - the card belongs to the publisher account, not to @orbis.trends
 *  - a clip with a playable embed is a video, everything else is an image
 *  - a YouTube clip always has an embed URL, built from its video id
 */

const express = require('express');
const crypto = require('crypto');

const db = require('../db');
const { ensurePublisher } = require('../worker/publishers');

const router = express.Router();

const state = { running: false, startedAt: null, finishedAt: null, error: null, counts: null };

function authorised(req) {
  const expected = process.env.BACKUP_TOKEN || '';
  if (!expected) return false;
  const given = String(req.get('x-backup-token') || '');
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function embedFor(clip) {
  if (clip.embed_url && clip.embed_url.trim()) return clip.embed_url;
  if (clip.source === 'youtube' && clip.source_id) return `https://www.youtube.com/embed/${clip.source_id}`;
  return '';
}

function runRepair() {
  state.running = true;
  state.startedAt = new Date().toISOString();
  state.error = null;
  state.counts = null;

  setImmediate(() => {
    try {
      const clips = db.prepare(
        `SELECT w.id AS clip_id, w.source, w.source_id, w.creator_name, w.thumbnail_url, w.embed_url,
                p.id AS post_id, p.user_id, p.media_type
           FROM worker_clips w JOIN posts p ON p.id = w.post_id
          WHERE w.decision = 'published' AND p.deleted_at IS NULL`
      ).all();

      const publishers = new Map();
      let created = 0;
      for (const clip of clips) {
        const name = (clip.creator_name || '').trim() || 'مصدر';
        if (!publishers.has(name)) {
          const before = db.prepare('SELECT id FROM users WHERE display_name = ? LIMIT 1').get(name);
          const account = ensurePublisher({ name, avatarUrl: clip.thumbnail_url || null });
          if (!before) created += 1;
          publishers.set(name, account);
        }
      }

      const updatePost = db.prepare('UPDATE posts SET user_id = ?, media_type = ?, updated_at = ? WHERE id = ?');
      const updateClip = db.prepare('UPDATE worker_clips SET embed_url = ? WHERE id = ?');
      const now = new Date().toISOString();

      let videos = 0, images = 0, moved = 0, embedsBackfilled = 0;
      const tx = db.transaction(() => {
        for (const clip of clips) {
          const account = publishers.get((clip.creator_name || '').trim() || 'مصدر');
          const embed = embedFor(clip);
          const mediaType = embed ? 'video' : 'image';
          if (embed && embed !== clip.embed_url) { updateClip.run(embed, clip.clip_id); embedsBackfilled += 1; }
          if (clip.user_id !== account.id) moved += 1;
          if (mediaType === 'video') videos += 1; else images += 1;
          updatePost.run(account.id, mediaType, now, clip.post_id);
        }
      });
      tx();

      const byType = db.prepare('SELECT media_type, count(*) AS n FROM posts GROUP BY media_type').all();
      const authors = db.prepare(
        `SELECT count(DISTINCT p.user_id) AS n FROM posts p JOIN worker_clips w ON w.post_id = p.id WHERE w.decision = 'published'`
      ).get();

      state.counts = {
        clips: clips.length, videos, images, movedToPublisher: moved, publishersCreated: created,
        publishersUsed: publishers.size, embedsBackfilled, mediaTypeNow: byType, distinctAuthors: authors.n,
      };
    } catch (error) {
      state.error = error && error.message ? error.message : String(error);
    } finally {
      state.running = false;
      state.finishedAt = new Date().toISOString();
    }
  });
}

router.post('/admin/repair', (req, res) => {
  if (!authorised(req)) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bad token' } });
  if (state.running) return res.status(409).json({ error: { code: 'BUSY', message: 'Already running' } });
  runRepair();
  return res.status(202).json({ started: true, startedAt: state.startedAt });
});

router.get('/admin/repair', (req, res) => {
  if (!authorised(req)) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bad token' } });
  return res.json(state);
});

module.exports = router;
