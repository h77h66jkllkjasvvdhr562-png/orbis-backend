'use strict';

/**
 * The publisher is the author.
 *
 * Every desk post used to be written by @orbis.trends, so a feed of sixty
 * different channels read as one spam account. Each source now gets its own
 * account - named for the channel or the outlet, cleaned like any other text -
 * and the post belongs to it. The desk still owns the pipeline; the card says
 * who published the thing.
 */

const crypto = require('crypto');
const bcrypt = require('bcrypt');
const config = require('../config');
const db = require('../db');
const { cleanText } = require('./textclean');

const CACHE = new Map();

function slugFor(name) {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0621-\u064A0-9\s_-]/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 24);
  const base = ascii || 'publisher';
  const hash = crypto.createHash('sha1').update(String(name)).digest('hex').slice(0, 6);
  return `${base}_${hash}`;
}

/**
 * The account that publishes on behalf of a source.
 * @param {{name: string, avatarUrl?: string}} source
 */
function ensurePublisher(source) {
  const displayName = cleanText(source.name, { max: 60 }) || 'مصدر';
  if (CACHE.has(displayName)) return CACHE.get(displayName);

  const username = slugFor(displayName);
  const existing = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (existing) {
    CACHE.set(displayName, existing);
    return existing;
  }

  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(),
    username,
    email: null,
    phone: null,
    password_hash: bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), config.bcryptRounds),
    display_name: displayName,
    bio: '',
    avatar_url: source.avatarUrl || null,
    created_at: now,
    updated_at: now,
  };
  db.prepare(
    `INSERT INTO users (id, username, email, phone, password_hash, display_name, bio, avatar_url, created_at, updated_at, account_kind)
     VALUES (@id, @username, @email, @phone, @password_hash, @display_name, @bio, @avatar_url, @created_at, @updated_at, 'desk')`
  ).run(row);
  const created = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
  CACHE.set(displayName, created);
  return created;
}

/** Move an existing post to its publisher's account. */
function reassign({ postId, publisherName }) {
  const publisher = ensurePublisher({ name: publisherName });
  db.prepare('UPDATE posts SET user_id = ? WHERE id = ?').run(publisher.id, postId);
  return publisher;
}

module.exports = { ensurePublisher, reassign, slugFor };
