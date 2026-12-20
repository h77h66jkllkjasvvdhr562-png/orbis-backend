'use strict';

/**
 * Kinds, as data.
 *
 * The list he named is the first rows, not the schema. A kind has a form — a
 * reel, a long piece, a post — its own rate, and its own sources. A kind with no
 * source is a kind that never appears, which is how a mix quietly becomes
 * football again, so the source count is part of what a kind reports.
 *
 * Long form is not a reel: a full film or a long episode gets its own slot and
 * its own rate, so the two-minute video slot is never filled with something
 * nobody finishes.
 */

const db = require('../db');

const KINDS = [
  { id: 'news', labelAr: 'أخبار', form: 'post', slotsPerHour: 60 },
  // A live channel is its own form: no end, so it is not a video slot, and it
  // is refreshed in place rather than served as a new item each cycle.
  { id: 'live', labelAr: 'بث مباشر', form: 'live', slotsPerHour: 3 },
  { id: 'sport', labelAr: 'رياضة', form: 'video', slotsPerHour: 30 },
  { id: 'comedy', labelAr: 'كوميديا', form: 'video', slotsPerHour: 12 },
  { id: 'art', labelAr: 'فن', form: 'video', slotsPerHour: 8 },
  { id: 'celebrity', labelAr: 'مشاهير', form: 'video', slotsPerHour: 10 },
  { id: 'social', labelAr: 'ترند', form: 'video', slotsPerHour: 10 },
  { id: 'mystery', labelAr: 'غموض', form: 'video', slotsPerHour: 6 },
  { id: 'horror', labelAr: 'رعب', form: 'video', slotsPerHour: 4 },
  { id: 'culture', labelAr: 'ثقافة', form: 'video', slotsPerHour: 6 },
  { id: 'religion', labelAr: 'دين', form: 'video', slotsPerHour: 6 },
  { id: 'cartoon', labelAr: 'كرتون', form: 'video', slotsPerHour: 8 },
  // Long form: its own rate, because a film is not a two-minute slot.
  // Gaming: Arabic gaming channels publish daily, so this is one of the better
  // supplied kinds rather than a thin one.
  { id: 'gaming', labelAr: 'ألعاب', form: 'video', slotsPerHour: 8 },
  // Journalism: a reporter or a pundit is a subject with a name and a channel,
  // and the names come out of the football items already ingested. No channel
  // list yet - it prints zero until the miner finds them.
  { id: 'journalism', labelAr: 'صحافة الكورة', form: 'video', slotsPerHour: 6 },
  { id: 'short_film', labelAr: 'فيلم قصير', form: 'long', slotsPerHour: 2 },
  { id: 'long_film', labelAr: 'فيلم طويل', form: 'long', slotsPerHour: 1 },
];

const byId = new Map(KINDS.map((kind) => [kind.id, kind]));

const upsert = db.prepare(
  `INSERT INTO kinds (id, label_ar, form, slots_per_hour, created_at)
   VALUES (@id, @label_ar, @form, @slots_per_hour, @created_at)
   ON CONFLICT(id) DO UPDATE SET label_ar = @label_ar, form = @form, slots_per_hour = @slots_per_hour`
);

function ensureKinds() {
  const now = new Date().toISOString();
  for (const kind of KINDS) upsert.run({ id: kind.id, label_ar: kind.labelAr, form: kind.form, slots_per_hour: kind.slotsPerHour, created_at: now });
  return KINDS.length;
}

function all() {
  return db.prepare('SELECT * FROM kinds ORDER BY slots_per_hour DESC, id').all();
}

function get(id) {
  return db.prepare('SELECT * FROM kinds WHERE id = ?').get(id) || byId.get(id) || null;
}

/** The kind an item belongs to, from the category the desk published it with. */
function kindOfCategory(category) {
  const value = String(category || '').trim();
  if (!value) return 'news';
  if (byId.has(value)) return value;
  if (value === 'sports') return 'sport';
  return 'news';
}

function formOf(kindId) {
  const kind = get(kindId);
  return kind ? kind.form : 'video';
}

/** Slots an hour for a kind, with long form counted separately. */
function rates() {
  const out = { video: 0, post: 0, long: 0, byKind: {} };
  for (const kind of all()) {
    out.byKind[kind.id] = { slotsPerHour: kind.slots_per_hour, form: kind.form };
    out[kind.form] = (out[kind.form] || 0) + kind.slots_per_hour;
  }
  return out;
}

module.exports = { KINDS, ensureKinds, all, get, kindOfCategory, formOf, rates };
