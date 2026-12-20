'use strict';

/**
 * Subjects: the machine, with the noun as data.
 *
 * A subject is a name, a type and the sources that name resolves to. A club is
 * one type; a news section, art, comedy, a celebrity and a social wave are the
 * others. The pipeline is the same for all of them: Google News by the name,
 * YouTube (the channel for a club, a search for the rest), the general feeds and
 * our users, in the same order, with the same label on every item and the same
 * top-up so a page is never empty.
 *
 * What changes per type is only what should: how much a subject has to appear
 * before it earns a page, and how long it may go quiet before it stops being
 * one. A comedy page and a club page do not go quiet on the same clock.
 */

const db = require('../db');

const TYPES = {
  club: {
    label: 'club',
    minItems: 3,
    minOutlets: 2,
    promoteWindowDays: 21,
    retireAfterDays: 14,
    youtube: 'channel',
    why: 'a club is written about every day, so it has to earn a page over three weeks and it may go quiet for two',
  },
  news_section: {
    label: 'news section',
    minItems: 2,
    minOutlets: 2,
    promoteWindowDays: 7,
    retireAfterDays: 3,
    youtube: 'search',
    why: 'a section is a running subject: two outlets inside a week is enough, and three quiet days means it has stopped moving',
  },
  art: {
    label: 'art',
    minItems: 2,
    minOutlets: 2,
    promoteWindowDays: 30,
    retireAfterDays: 21,
    youtube: 'search',
    why: 'art moves slowly and an exhibition can be news for a month, so the window is long and the quiet allowance is long too',
  },
  comedy: {
    label: 'comedy',
    minItems: 2,
    minOutlets: 2,
    promoteWindowDays: 14,
    retireAfterDays: 7,
    youtube: 'search',
    why: 'comedy is bursty: it earns a page inside two weeks and goes quiet for a week without meaning it is over',
  },
  celebrity: {
    label: 'celebrity',
    minItems: 2,
    minOutlets: 2,
    promoteWindowDays: 14,
    retireAfterDays: 10,
    youtube: 'search',
    why: 'a person is newsworthy in bursts, and ten quiet days is the point at which the page is guessing',
  },
  social: {
    label: 'social',
    minItems: 2,
    minOutlets: 1,
    promoteWindowDays: 3,
    retireAfterDays: 2,
    youtube: 'search',
    why: 'a social wave is one thing moving now: a single outlet is enough, and two quiet days means it has passed',
  },
};

const upsert = db.prepare(
  `INSERT INTO subjects (id, slug, kind, name, name_latin, aliases, news_query, channel_id, channel_title,
                         channel_state, status, created_at)
   VALUES (@id, @slug, @kind, @name, @name_latin, @aliases, @news_query, @channel_id, @channel_title,
           @channel_state, 'active', @created_at)
   ON CONFLICT(slug) DO UPDATE SET
     kind = @kind, name = @name, name_latin = @name_latin, aliases = @aliases,
     news_query = CASE WHEN subjects.news_query = '' THEN @news_query ELSE subjects.news_query END`
);

function register(subject) {
  const kind = TYPES[subject.kind] ? subject.kind : null;
  if (!kind) throw new Error(`Unknown subject type "${subject.kind}". Known: ${Object.keys(TYPES).join(', ')}`);
  const slug = subject.slug || subject.name;
  upsert.run({
    id: subject.id || slug,
    slug,
    kind,
    name: subject.name,
    name_latin: subject.nameLatin || '',
    aliases: JSON.stringify(subject.aliases && subject.aliases.length ? subject.aliases : [subject.name]),
    news_query: subject.newsQuery || subject.name,
    channel_id: subject.channelId || '',
    channel_title: subject.channelTitle || '',
    channel_state: subject.channelId ? 'resolved' : 'unresolved',
    created_at: new Date().toISOString(),
  });
  return get(slug);
}

function get(slugOrId) {
  return db.prepare('SELECT * FROM subjects WHERE slug = ? OR id = ?').get(slugOrId, slugOrId) || null;
}

function list({ kind = null, limit = 50 } = {}) {
  return kind
    ? db.prepare("SELECT * FROM subjects WHERE kind = ? AND status = 'active' ORDER BY name LIMIT ?").all(kind, limit)
    : db.prepare("SELECT * FROM subjects WHERE status = 'active' ORDER BY kind, name LIMIT ?").all(limit);
}

function barFor(kind) {
  const type = TYPES[kind];
  if (!type) return null;
  const { minItems, minOutlets, promoteWindowDays, retireAfterDays, why, label } = type;
  return { label, minItems, minOutlets, promoteWindowDays, retireAfterDays, why };
}

function aliasesOf(row) {
  let aliases = [];
  try {
    aliases = JSON.parse(row.aliases || '[]');
  } catch (err) {
    aliases = [];
  }
  const terms = new Set([row.name, ...aliases].filter(Boolean));
  for (const term of [...terms]) terms.add(term.replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه'));
  return [...terms].filter((term) => term.length >= 3).slice(0, 16);
}

/** An item belongs to a page. Written when it is published. */
function recordItem(subjectId, postId, role = 'own', note = '') {
  if (!subjectId || !postId) return;
  db.prepare('INSERT OR IGNORE INTO subject_items (subject_id, post_id, role, note, at) VALUES (?, ?, ?, ?, ?)').run(
    subjectId,
    postId,
    role,
    note,
    new Date().toISOString()
  );
  db.prepare(
    `UPDATE subjects SET item_count = item_count + 1, last_item_at = ?,
       source_counts = json_set(COALESCE(NULLIF(source_counts, ''), '{}'), '$.' || @role,
         COALESCE(json_extract(COALESCE(NULLIF(source_counts, ''), '{}'), '$.' || @role), 0) + 1)
     WHERE id = @id`
  ).run(new Date().toISOString(), { role, id: subjectId });
}

module.exports = { TYPES, register, get, list, barFor, aliasesOf, recordItem };
